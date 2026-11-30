/**
 * KashForge's undo history and model editing rules, on the workspace store:
 * every change is one undo step, operations take solids that are free, and
 * nothing that another feature is built from can be deleted on its own.
 * Pure: no browser.
 * Run: npx playwright test tests/cad-history.spec.ts
 */
import { expect, test } from '@playwright/test';

import { parseDocument, serializeDocument } from '@/features/cad/documents/document';
import { createCadStore, currentMeasureOutcome, HISTORY_LIMIT, measureQuery, statusesAfterChange, type FeatureStatus } from '@/features/cad/state/store';
import { featureKey, type Feature } from '@/features/cad/documents/features';

type Store = ReturnType<typeof createCadStore>;

function add(store: Store, type: 'box' | 'cylinder', params: Record<string, number> = {}) {
  store.getState().startDraft(type);
  for (const [k, v] of Object.entries(params)) store.getState().setDraftParam(k, v);
  const r = store.getState().commitDraft();
  if (!r.ok) throw new Error(r.error);
  return r.id;
}

function apply(store: Store, type: 'boolean' | 'shell' | 'transform', params: Record<string, number | string | string[]>) {
  store.getState().startDraft(type, params);
  const r = store.getState().commitDraft();
  if (!r.ok) throw new Error(r.error);
  return r.id;
}

const names = (store: Store) => store.getState().features.map((f) => f.name);

test('every change is one undo step, and redo replays it', () => {
  const store = createCadStore();
  add(store, 'box');
  add(store, 'cylinder');
  expect(names(store)).toEqual(['Box 1', 'Cylinder 1']);
  expect(store.getState().past.map((h) => h.label)).toEqual(['Add Box 1', 'Add Cylinder 1']);

  store.getState().undo();
  expect(names(store)).toEqual(['Box 1']);
  expect(store.getState().future[0].label).toBe('Add Cylinder 1');
  store.getState().undo();
  expect(names(store)).toEqual([]);
  store.getState().undo();
  expect(names(store)).toEqual([]);

  store.getState().redo();
  store.getState().redo();
  expect(names(store)).toEqual(['Box 1', 'Cylinder 1']);
  expect(store.getState().future).toEqual([]);
});

test('a new change after undo drops the redo steps', () => {
  const store = createCadStore();
  add(store, 'box');
  store.getState().undo();
  add(store, 'cylinder');
  expect(store.getState().future).toEqual([]);
  expect(names(store)).toEqual(['Cylinder 1']);
});

test('edits, renames, hiding and new project are all undoable', () => {
  const store = createCadStore();
  const id = add(store, 'box');
  store.getState().updateFeatureParam(id, 'length', 5000);
  store.getState().renameFeature(id, 'Chamber');
  store.getState().setFeatureVisible(id, false);
  store.getState().renameProject('Sopore store');
  store.getState().newProject();
  expect(store.getState().features).toEqual([]);
  expect(store.getState().projectName).toBe('Untitled project');
  expect(store.getState().past.slice(-5).map((h) => h.label)).toEqual(['Change Box 1', 'Rename Box 1', 'Hide Chamber', 'Rename project', 'New project']);

  // Back past New project, Rename project and Hide: the chamber as it was after its rename.
  for (let i = 0; i < 3; i++) store.getState().undo();
  const f = store.getState().features[0] as Extract<Feature, { type: 'box' }>;
  expect(f.name).toBe('Chamber');
  expect(f.params.length).toBe(5000);
  expect(f.visible).toBe(true);
});

test('undo marks changed features and everything built from them as rebuilding', () => {
  const store = createCadStore();
  const room = add(store, 'box', { length: 12000, width: 8000, height: 5000 });
  const walls = apply(store, 'shell', { target: room, thickness: 100 });
  const ok: FeatureStatus = { state: 'ok', key: 'k', volumeMm3: 1, areaMm2: 1, bounds: { min: [0, 0, 0], max: [1, 1, 1] } };
  const statuses = { [room]: ok, [walls]: ok };
  const before = store.getState().features;
  const after = before.map((f) => (f.id === room ? ({ ...f, params: { ...f.params, height: 6000 } } as Feature) : f));
  const next = statusesAfterChange(before, after, statuses);
  expect(next[room].state).toBe('building');
  expect(next[walls].state).toBe('building');
  expect(next[walls]).toMatchObject({ lastOk: { state: 'ok' } });
});

test('operations take free solids: the selected one first, never the same solid twice', () => {
  const store = createCadStore();
  const a = add(store, 'box');
  const b = add(store, 'box');
  store.getState().select({ kind: 'feature', id: a });
  store.getState().startDraft('boolean', { op: 'cut' });
  expect(store.getState().draft?.params.target).toBe(a);
  expect(store.getState().activeTool).toBe('cut');
  store.getState().setDraftParam('tools', [b]);
  store.getState().setDraftParam('target', b);
  expect(store.getState().draft?.params.tools).toEqual([]);
  expect(store.getState().commitDraft()).toEqual({ ok: false, error: 'Pick at least one tool solid.' });

  store.getState().setDraftParam('target', a);
  store.getState().setDraftParam('tools', [b]);
  const cutId = store.getState().commitDraft();
  expect(cutId.ok).toBe(true);
  expect(names(store)).toEqual(['Box 1', 'Box 2', 'Cut 1']);

  // Box 1 is now part of Cut 1: another operation cannot take it.
  store.getState().startDraft('shell', { target: a });
  expect(store.getState().commitDraft()).toEqual({ ok: false, error: 'Box 1 is already part of Cut 1.' });
});

test('a solid that is part of an operation cannot be deleted on its own; deleting the operation frees it', () => {
  const store = createCadStore();
  const room = add(store, 'box');
  const walls = apply(store, 'shell', { target: room, thickness: 100 });
  expect(store.getState().removeFeature(room)).toEqual({ ok: false, error: 'Box 1 is part of Shell 1. Delete Shell 1 first.' });
  expect(store.getState().removeFeature(walls).ok).toBe(true);
  expect(names(store)).toEqual(['Box 1']);
  store.getState().undo();
  expect(names(store)).toEqual(['Box 1', 'Shell 1']);
});

test('the inputs of an operation stay selectable for editing, even though they are not drawn', () => {
  const store = createCadStore();
  const room = add(store, 'box');
  apply(store, 'shell', { target: room, thickness: 100 });
  store.getState().select({ kind: 'feature', id: room });
  expect(store.getState().selection).toEqual({ kind: 'feature', id: room });
  expect(store.getState().updateFeatureParam(room, 'height', 3000).ok).toBe(true);
});

test(`history keeps the last ${HISTORY_LIMIT} steps`, () => {
  const store = createCadStore();
  const id = add(store, 'box');
  for (let i = 1; i <= HISTORY_LIMIT + 20; i++) store.getState().updateFeatureParam(id, 'length', 1000 + i);
  expect(store.getState().past).toHaveLength(HISTORY_LIMIT);
});

test('the model saves to a project file and loads back, starting a fresh history', () => {
  const store = createCadStore();
  const room = add(store, 'box', { length: 12000 });
  apply(store, 'shell', { target: room, thickness: 150, open: 'top' });
  store.getState().renameProject('Shopian CA store');
  const text = serializeDocument(store.getState().toDocument());

  const parsed = parseDocument(text);
  if (!parsed.ok) throw new Error(parsed.error);
  const other = createCadStore();
  add(other, 'cylinder');
  other.getState().loadDocument(parsed.doc);
  expect(other.getState().projectName).toBe('Shopian CA store');
  expect(other.getState().features).toEqual(store.getState().features);
  expect(other.getState().past).toEqual([]);
  expect(Object.values(other.getState().featureStatus).every((s) => s.state === 'building')).toBe(true);
});

test.describe('sketches', () => {
  function sketch(store: Store, params: Record<string, number | string | number[]> = {}) {
    store.getState().startDraft('sketch');
    for (const [k, v] of Object.entries(params)) store.getState().setDraftParam(k, v);
    const r = store.getState().commitDraft();
    if (!r.ok) throw new Error(r.error);
    return r.id;
  }

  test('changing the outline kind keeps its place, and drops settings the new kind does not have', () => {
    const store = createCadStore();
    store.getState().startDraft('sketch');
    store.getState().setDraftParam('plane', 'XZ');
    store.getState().setDraftParam('profile', 'circle');
    expect(store.getState().draft?.params).toEqual({ plane: 'XZ', offset: 0, profile: 'circle', u: 1000, v: 500, radius: 500 });
    store.getState().setDraftParam('width', 3000); // a circle has no width: ignored
    expect(store.getState().draft?.params).not.toHaveProperty('width');
    const r = store.getState().commitDraft();
    expect(r.ok).toBe(true);
    expect(names(store)).toEqual(['Sketch 1']);

    // On a saved sketch the change is one undo step.
    const id = store.getState().features[0].id;
    expect(store.getState().updateFeatureParam(id, 'profile', 'polygon')).toEqual({ ok: true, id });
    // A polygon starts as the circle's bounding square, ready to edit corner by corner.
    expect(store.getState().features[0].params).toEqual({ plane: 'XZ', offset: 0, profile: 'polygon', points: [500, 0, 1500, 0, 1500, 1000, 500, 1000] });
    store.getState().undo();
    expect(store.getState().features[0].params).toMatchObject({ profile: 'circle', radius: 500 });
  });

  test('a bad outline is refused with the reason, and nothing is added', () => {
    const store = createCadStore();
    store.getState().startDraft('sketch');
    store.getState().setDraftParam('cornerRadius', 600);
    expect(store.getState().commitDraft()).toEqual({ ok: false, error: 'The corner radius must be less than half the shorter side (under 500 mm).' });
    expect(store.getState().features).toEqual([]);
  });

  test('extrude and revolve start from a free sketch; other operations never take one', () => {
    const store = createCadStore();
    const box = add(store, 'box');
    const s1 = sketch(store);
    const s2 = sketch(store);
    store.getState().select({ kind: 'feature', id: s1 });
    store.getState().startDraft('extrude');
    expect(store.getState().draft?.params.target).toBe(s1);
    expect(store.getState().activeTool).toBe('extrude');
    const e = store.getState().commitDraft();
    expect(e.ok).toBe(true);
    expect(names(store)).toEqual(['Box 1', 'Sketch 1', 'Sketch 2', 'Extrude 1']);

    // Sketch 1 is now part of Extrude 1: revolve picks the free sketch instead.
    store.getState().startDraft('revolve');
    expect(store.getState().draft?.params.target).toBe(s2);
    store.getState().cancelDraft();

    // Shell picks the newest free solid, which is the extrusion, not a sketch.
    store.getState().select(null);
    store.getState().startDraft('shell');
    expect(store.getState().draft?.params.target).toBe(e.ok ? e.id : '');
    store.getState().setDraftParam('target', s2);
    expect(store.getState().commitDraft()).toEqual({ ok: false, error: 'Shell 1 needs solids, and Sketch 2 is a sketch. Extrude or revolve it first.' });
    store.getState().setDraftParam('target', box);
    expect(store.getState().commitDraft().ok).toBe(true);
  });
});

test('fillet and chamfer take the selected solid, never a sketch, and their edge rule is undoable', () => {
  const store = createCadStore();
  const a = add(store, 'box');
  add(store, 'box');
  store.getState().select({ kind: 'feature', id: a });
  store.getState().startDraft('fillet');
  expect(store.getState().activeTool).toBe('fillet');
  expect(store.getState().draft?.params).toEqual({ target: a, radius: 100, edges: 'vertical' });
  store.getState().setDraftParam('edges', 'top');
  const f = store.getState().commitDraft();
  expect(f.ok).toBe(true);
  expect(names(store)).toEqual(['Box 1', 'Box 2', 'Fillet 1']);

  const id = f.ok ? f.id : '';
  expect(store.getState().updateFeatureParam(id, 'edges', 'sideways')).toEqual({ ok: false, error: 'Choose one of the listed options.' });
  expect(store.getState().updateFeatureParam(id, 'edges', 'all')).toEqual({ ok: true, id });
  store.getState().undo();
  expect(store.getState().features[2].params).toEqual({ target: a, radius: 100, edges: 'top' });

  store.getState().startDraft('sketch');
  const s = store.getState().commitDraft();
  store.getState().startDraft('chamfer', { target: s.ok ? s.id : '' });
  expect(store.getState().commitDraft()).toEqual({ ok: false, error: 'Chamfer 1 needs solids, and Sketch 1 is a sketch. Extrude or revolve it first.' });
});

test.describe('the Measure tool', () => {
  const answer = (a: string, b: string, keyA: string, keyB: string, distanceMm: number) =>
    ({ ok: true, a, b, keyA, keyB, distanceMm, pointA: [0, 0, 0], pointB: [distanceMm, 0, 0], contact: 'apart', overlapMm3: 0, inner: null }) as const;

  test('starts from the selected body and the newest other one; clicks in the view pick From, then To', () => {
    const store = createCadStore();
    const a = add(store, 'box');
    const b = add(store, 'box');
    const c = add(store, 'box');
    store.getState().select({ kind: 'feature', id: a });
    store.getState().startMeasure();
    expect(store.getState().activeTool).toBe('measure');
    expect(store.getState().measure).toEqual({ a, b: c, next: 'a', outcome: null });

    store.getState().select({ kind: 'feature', id: b });
    expect(store.getState().measure).toMatchObject({ a: b, b: c, next: 'b' });
    // Picking the body already on the other side changes nothing.
    store.getState().select({ kind: 'feature', id: b });
    expect(store.getState().measure).toMatchObject({ a: b, b: c, next: 'b' });
    store.getState().select({ kind: 'feature', id: a });
    expect(store.getState().measure).toMatchObject({ a: b, b: a, next: 'a' });
    // A datum plane is not a body.
    store.getState().select({ kind: 'datum', id: 'plane-xy' });
    expect(store.getState().measure).toMatchObject({ a: b, b: a });
  });

  test('asks only about two shown, built bodies, and keeps an answer only for their current shapes', () => {
    const store = createCadStore();
    const a = add(store, 'box');
    const b = add(store, 'box');
    // What the worker would report for the model as it is now.
    const built = () => {
      const summaries = store.getState().features.map((f) => ({ id: f.id, key: featureKey(f), state: 'ok' as const, volumeMm3: 1, areaMm2: 1, bounds: { min: [0, 0, 0] as const, max: [1, 1, 1] as const } }));
      store.getState().applyBuild(summaries, [], []);
      return Object.fromEntries(summaries.map((x) => [x.id, x.key]));
    };
    store.getState().select(null); // no selection: the two newest bodies, in model order
    store.getState().startMeasure();
    expect(measureQuery(store.getState())).toBeNull(); // nothing is built yet
    const k1 = built();
    expect(measureQuery(store.getState())).toEqual({ a, b, keyA: k1[a], keyB: k1[b] });

    store.getState().setMeasureOutcome(answer(a, b, k1[a], k1[b], 1500));
    expect(currentMeasureOutcome(store.getState())).toMatchObject({ distanceMm: 1500 });

    // Box 1 changes: the old answer no longer counts, and a late answer for the old shapes is dropped.
    store.getState().updateFeatureParam(a, 'length', 3000);
    expect(currentMeasureOutcome(store.getState())).toBeNull();
    const k2 = built();
    expect(k2[a]).not.toBe(k1[a]);
    store.getState().setMeasureOutcome(answer(a, b, k1[a], k1[b], 1500));
    expect(currentMeasureOutcome(store.getState())).toBeNull();
    store.getState().setMeasureOutcome(answer(a, b, k2[a], k2[b], 900));
    expect(currentMeasureOutcome(store.getState())).toMatchObject({ distanceMm: 900 });

    // An answer for another pair is not kept.
    store.getState().setMeasureOutcome(answer(b, a, k2[b], k2[a], 1));
    expect(currentMeasureOutcome(store.getState())).toMatchObject({ distanceMm: 900 });

    // A hidden body is not measured.
    store.getState().setFeatureVisible(b, false);
    expect(measureQuery(store.getState())).toBeNull();
  });

  test('undo keeps it open; a new feature, a new project or Done closes it', () => {
    const store = createCadStore();
    add(store, 'box');
    add(store, 'box');
    store.getState().startMeasure();
    store.getState().undo();
    expect(store.getState().activeTool).toBe('measure');
    expect(store.getState().measure).not.toBeNull();
    store.getState().redo();
    store.getState().startDraft('cylinder');
    expect(store.getState().measure).toBeNull();
    store.getState().cancelDraft();
    store.getState().startMeasure();
    store.getState().closeMeasure();
    expect(store.getState()).toMatchObject({ measure: null, activeTool: 'select' });
    store.getState().startMeasure();
    store.getState().newProject();
    expect(store.getState().measure).toBeNull();
  });
});

test('a chamber is placed past the model, framed when built, and never offered to an operation', () => {
  const store = createCadStore();
  const box = add(store, 'box');
  store.getState().applyBuild(
    store.getState().features.map((f) => ({ id: f.id, key: featureKey(f), state: 'ok' as const, volumeMm3: 1, areaMm2: 1, bounds: { min: [0, 0, 0] as const, max: [2000, 1000, 1000] as const } })),
    [],
    [],
  );
  store.getState().startDraft('chamber');
  expect(Number(store.getState().draft?.params.x)).toBeGreaterThan(2000);
  const r = store.getState().commitDraft();
  expect(r.ok).toBe(true);
  expect(names(store)).toEqual(['Box 1', 'Chamber 1']);
  expect(store.getState().fitPending).toBe(true);

  // Shell starts from a solid, never the chamber, even with the chamber selected.
  store.getState().select({ kind: 'feature', id: r.ok ? r.id : '' });
  store.getState().startDraft('shell');
  expect(store.getState().draft?.params.target).toBe(box);

  // Edits to a chamber are checked as a whole: the door must still fit.
  const id = r.ok ? r.id : '';
  expect(store.getState().updateFeatureParam(id, 'width', 4000)).toEqual({
    ok: false,
    error: 'The door does not fit in the front wall: 2,800 mm from the left wall plus 2,400 mm wide is more than the 4,000 mm width.',
  });
  expect(store.getState().updateFeatureParam(id, 'length', 14_000)).toEqual({ ok: true, id });
});

test('a cold store is placed past the model, its sides are a choice, and operations never take it', () => {
  const store = createCadStore();
  store.getState().startDraft('store');
  store.getState().setDraftParam('sides', 'left');
  store.getState().setDraftParam('count', 2);
  const r = store.getState().commitDraft();
  expect(r.ok).toBe(true);
  expect(names(store)).toEqual(['Cold store 1']);
  const id = r.ok ? r.id : '';
  expect(store.getState().features[0].params).toMatchObject({ sides: 'left', count: 2 });
  expect(store.getState().updateFeatureParam(id, 'sides', 'middle')).toEqual({ ok: false, error: 'Choose one of the listed options.' });
  expect(store.getState().updateFeatureParam(id, 'sides', 'lbank')).toEqual({ ok: true, id });
  store.getState().startDraft('shell', { target: id });
  expect(store.getState().commitDraft()).toEqual({ ok: false, error: 'Shell 1 cannot take Cold store 1: a chamber or cold store is changed only in its own panel.' });
});

test('changing what a chamber stores is one undoable step that brings that kind’s example sizes', () => {
  const store = createCadStore();
  store.getState().startDraft('chamber');
  store.getState().setDraftParam('storage', 'cartons');
  expect(store.getState().draft?.params).toMatchObject({ storage: 'cartons', binL: 500, placeL: 1200, base: 150 });
  const r = store.getState().commitDraft();
  const id = r.ok ? r.id : '';
  expect(store.getState().updateFeatureParam(id, 'storage', 'bins')).toEqual({ ok: true, id });
  expect(store.getState().features[0].params).toMatchObject({ storage: 'bins', binL: 1200, binH: 800 });
  store.getState().undo();
  expect(store.getState().features[0].params).toMatchObject({ storage: 'cartons', binL: 500 });
});
