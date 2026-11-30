/**
 * KashForge workspace logic: grid snapping, datum planes, camera maths,
 * the toolbar's phase labels and the workspace store. Pure: no browser.
 * Run: npx playwright test tests/cad-model.spec.ts
 */
import { expect, test } from '@playwright/test';

import { DATUM_PLANES, axisName, datumById, planeYAxis } from '@/features/cad/datums';
import { FEATURE_INFO, MAX_FEATURES, featureKey, newFeatureId, nextFeatureName, validateParams, type Feature } from '@/features/cad/documents/features';
import { createCadStore, placementX, type BuildSummary } from '@/features/cad/state/store';
import { CURRENT_PHASE, NOT_BUILT_YET, TOOLS, isToolAvailable } from '@/features/cad/tools';
import {
  EMPTY_SCENE_BOUNDS,
  VIEW_DIRECTIONS,
  clippingPlanes,
  cross,
  fitDistance,
  fitView,
  length,
  normalize,
  type Vec3,
} from '@/features/cad/utils/camera';
import { isValidGridSpacing, majorSpacing, snap, snapPoint } from '@/features/cad/utils/grid';

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function expectVec(actual: Vec3, expected: Vec3) {
  actual.forEach((v, i) => expect(Math.abs(v - expected[i]), `${actual} vs ${expected}`).toBeLessThan(1e-9));
}

test.describe('grid snapping', () => {
  test('snaps to the nearest line in both directions', () => {
    expect(snap(149, 100)).toBe(100);
    expect(snap(151, 100)).toBe(200);
    expect(snap(-149, 100)).toBe(-100);
    expect(snapPoint({ x: 1049, y: -951 }, 100)).toEqual({ x: 1000, y: -1000 });
  });

  test('gives clean numbers: no minus zero, no float noise', () => {
    expect(Object.is(snap(-10, 100), 0)).toBe(true);
    expect(snap(0.1 + 0.2, 0.1)).toBe(0.3);
  });

  test('leaves the value alone when the step cannot be used', () => {
    expect(snap(1234.5678, 0)).toBe(1234.568);
    expect(snap(1234.5678, Number.NaN)).toBe(1234.568);
  });

  test('checks grid spacing limits', () => {
    expect(majorSpacing(100)).toBe(1000);
    expect(isValidGridSpacing(1)).toBe(true);
    expect(isValidGridSpacing(10_000)).toBe(true);
    for (const bad of [0, -100, 0.5, 10_001, Number.NaN, Infinity]) expect(isValidGridSpacing(bad), String(bad)).toBe(false);
  });
});

test.describe('datum planes', () => {
  test('match Replicad 1.2.1 named planes exactly', () => {
    // Copied from replicad's plane table: { dir, xAxis } for XY, XZ and YZ.
    const replicad = { XY: { dir: [0, 0, 1], xAxis: [1, 0, 0] }, XZ: { dir: [0, -1, 0], xAxis: [1, 0, 0] }, YZ: { dir: [1, 0, 0], xAxis: [0, 1, 0] } } as const;
    expect(DATUM_PLANES.map((p) => p.replicadName)).toEqual(['XY', 'XZ', 'YZ']);
    for (const p of DATUM_PLANES) {
      expectVec(p.normal, replicad[p.replicadName].dir);
      expectVec(p.xAxis, replicad[p.replicadName].xAxis);
    }
  });

  test('each plane has a right-handed, orthonormal axis set', () => {
    for (const p of DATUM_PLANES) {
      const y = planeYAxis(p);
      expect(dot(p.xAxis, p.normal)).toBe(0);
      expect(length(y)).toBeCloseTo(1, 12);
      expectVec(cross(p.xAxis, y), p.normal);
    }
    expectVec(planeYAxis(datumById('plane-xy')), [0, 1, 0]);
    expectVec(planeYAxis(datumById('plane-xz')), [0, 0, 1]);
    expectVec(planeYAxis(datumById('plane-yz')), [0, 0, 1]);
  });

  test('names axes for the properties panel', () => {
    expect(axisName([0, 0, 1])).toBe('+Z');
    expect(axisName([0, -1, 0])).toBe('−Y');
  });
});

test.describe('camera', () => {
  test('standard views point the right way in a Z-up world', () => {
    for (const d of Object.values(VIEW_DIRECTIONS)) expect(length(d)).toBeCloseTo(1, 12);
    expectVec(VIEW_DIRECTIONS.front, [0, -1, 0]);
    expectVec(VIEW_DIRECTIONS.right, [1, 0, 0]);
    expect(VIEW_DIRECTIONS.top[2]).toBeGreaterThan(0.999);
    expect(VIEW_DIRECTIONS.top[1]).toBeLessThan(0);
    expect(VIEW_DIRECTIONS.iso.every((c) => Math.abs(Math.abs(c) - 1 / Math.sqrt(3)) < 1e-12)).toBe(true);
  });

  test('fit distance keeps the whole model in view at any window shape', () => {
    for (const radius of [10, 1500, 20_000]) {
      for (const aspect of [0.5, 1, 1.6, 3]) {
        const d = fitDistance(radius, 40, aspect);
        const vertical = (40 * Math.PI) / 180;
        const horizontal = 2 * Math.atan(Math.tan(vertical / 2) * aspect);
        const subtended = Math.asin(radius / d);
        expect(subtended, `r=${radius} aspect=${aspect}`).toBeLessThanOrEqual(Math.min(vertical, horizontal) / 2 + 1e-12);
      }
    }
    expect(fitDistance(2000, 40, 1.6)).toBeCloseTo(2 * fitDistance(1000, 40, 1.6), 6);
    expect(fitDistance(1000, 40, 0.5)).toBeGreaterThan(fitDistance(1000, 40, 2));
  });

  test('fit places the camera along the asked direction', () => {
    const placement = fitView(EMPTY_SCENE_BOUNDS, VIEW_DIRECTIONS.iso, 40, 1.6);
    expectVec(placement.target, EMPTY_SCENE_BOUNDS.center);
    expectVec(normalize(placement.position), VIEW_DIRECTIONS.iso);
  });

  test('clipping planes follow the zoom and stay valid', () => {
    for (const distance of [0, 10, 1000, 5000, 100_000, 2_000_000]) {
      const { near, far } = clippingPlanes(distance);
      expect(near, String(distance)).toBeGreaterThan(0);
      expect(far, String(distance)).toBeGreaterThan(near);
      expect(far).toBeGreaterThanOrEqual(200_000);
      if (distance >= 10) expect(near).toBeLessThan(distance);
    }
  });

  test('refuses to normalise a zero vector', () => {
    expect(() => normalize([0, 0, 0])).toThrow();
  });
});

test.describe('toolbar phases', () => {
  test('every tool the workspace promises is listed once, with a real phase', () => {
    const ids = TOOLS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ['new', 'open', 'save', 'undo', 'redo', 'select', 'sketch', 'extrude', 'revolve', 'box', 'cylinder', 'chamber', 'store', 'union', 'cut', 'intersect', 'shell', 'fillet', 'chamfer', 'move', 'measure', 'fit', 'grid', 'axes', 'export', 'settings']) {
      expect(ids, id).toContain(id);
    }
    for (const t of TOOLS) {
      expect(t.phase, t.id).toBeGreaterThanOrEqual(1);
      expect(t.phase, t.id).toBeLessThanOrEqual(7);
      expect(t.hint.length, t.id).toBeGreaterThan(10);
    }
  });

  test('only the tools that work are enabled', () => {
    // Raise this list together with CURRENT_PHASE and NOT_BUILT_YET, never ahead of the code.
    expect(CURRENT_PHASE).toBe(6);
    expect([...NOT_BUILT_YET]).toEqual([]);
    expect(TOOLS.filter((t) => isToolAvailable(t)).map((t) => t.id)).toEqual(['new', 'open', 'save', 'export', 'undo', 'redo', 'select', 'sketch', 'extrude', 'revolve', 'box', 'cylinder', 'chamber', 'store', 'union', 'cut', 'intersect', 'shell', 'fillet', 'chamfer', 'move', 'measure', 'fit', 'grid', 'axes', 'settings']);
    // A tool of a later phase is never enabled.
    // Every tool is built: none is shown waiting for a later phase now.
    expect(TOOLS.every((t) => isToolAvailable(t))).toBe(true);
  });
});

test.describe('workspace store', () => {
  test('starts with the defaults the workspace documents', () => {
    const s = createCadStore().getState();
    expect(s.selection).toBeNull();
    expect(s.showGrid && s.showAxes && s.snap).toBe(true);
    expect(s.gridMm).toBe(100);
    expect(Object.values(s.datumVisible)).toEqual([true, true, true]);
    expect(s.panels).toEqual({ tree: true, inspector: true });
    expect(createCadStore({ compact: true }).getState().panels).toEqual({ tree: false, inspector: false });
  });

  test('a hidden plane cannot stay selected or hovered, or be selected', () => {
    const store = createCadStore();
    store.getState().select({ kind: 'datum', id: 'plane-xz' });
    store.getState().setHover({ kind: 'datum', id: 'plane-xz' });
    store.getState().setDatumVisible('plane-xz', false);
    expect(store.getState().selection).toBeNull();
    expect(store.getState().hover).toBeNull();
    store.getState().select({ kind: 'datum', id: 'plane-xz' });
    expect(store.getState().selection).toBeNull();
    store.getState().select({ kind: 'datum', id: 'plane-xy' });
    store.getState().setAllDatumsVisible(false);
    expect(store.getState().selection).toBeNull();
  });

  test('refuses grid spacing outside 1 mm to 10 m and keeps the old value', () => {
    const store = createCadStore();
    for (const bad of [0, -50, Number.NaN, 20_000]) {
      expect(store.getState().setGridMm(bad), String(bad)).toBe(false);
      expect(store.getState().gridMm).toBe(100);
    }
    expect(store.getState().setGridMm(50)).toBe(true);
    expect(store.getState().gridMm).toBe(50);
  });

  test('asking for the same view twice runs it twice', () => {
    const store = createCadStore();
    store.getState().requestView({ kind: 'fit' });
    const first = store.getState().viewCommand?.seq;
    store.getState().requestView({ kind: 'fit' });
    expect(store.getState().viewCommand?.seq).toBe((first ?? 0) + 1);
  });

  test('an unchanged pointer position does not wake the screen', () => {
    const store = createCadStore();
    let updates = 0;
    store.subscribe(() => updates++);
    store.getState().setCursor({ x: 100, y: 200 });
    store.getState().setCursor({ x: 100, y: 200 });
    store.getState().select(null);
    store.getState().setHover(null);
    expect(updates).toBe(1);
  });
});

test.describe('feature definitions', () => {
  test('defaults pass their own checks', () => {
    for (const type of ['box', 'cylinder'] as const) expect(validateParams(type, { ...FEATURE_INFO[type].defaults }).ok, type).toBe(true);
  });

  test('a bad value is refused with the field and its limits named', () => {
    expect(validateParams('box', { ...FEATURE_INFO.box.defaults, length: 0 })).toEqual({
      ok: false,
      error: 'Length (X) must be between 0.1 mm and 10,00,000 mm.',
    });
    expect(validateParams('cylinder', { ...FEATURE_INFO.cylinder.defaults, z: -2_000_000 })).toEqual({
      ok: false,
      error: 'Base Z must be between -10,00,000 mm and 10,00,000 mm.',
    });
    expect(validateParams('box', { ...FEATURE_INFO.box.defaults, height: Number.NaN }).ok).toBe(false);
    expect(validateParams('box', { ...FEATURE_INFO.box.defaults, colour: 1 }).ok).toBe(false);
  });

  test('the geometry key ignores name and visibility', () => {
    const f: Feature = { id: 'a', name: 'Box 1', visible: true, type: 'box', params: { length: 1, width: 2, height: 3, x: 0, y: 0, z: 0 } };
    expect(featureKey({ ...f, name: 'Other', visible: false } as Feature)).toBe(featureKey(f));
    expect(featureKey({ ...f, params: { ...f.params, height: 4 } } as Feature)).not.toBe(featureKey(f));
  });

  test('ids are short, readable and unique; names count up per type', () => {
    const ids = new Set(Array.from({ length: 2000 }, () => newFeatureId()));
    expect(ids.size).toBe(2000);
    for (const id of [...ids].slice(0, 20)) expect(id).toMatch(/^f-[0-9a-z]{10}$/);
    const existing = [
      { type: 'box' as const, name: 'Box 2' },
      { type: 'box' as const, name: 'Chamber' },
      { type: 'cylinder' as const, name: 'Cylinder 7' },
    ];
    expect(nextFeatureName('Box', existing)).toBe('Box 3');
    expect(nextFeatureName('Cylinder', existing)).toBe('Cylinder 8');
    expect(nextFeatureName('Box', [])).toBe('Box 1');
    expect(nextFeatureName('Cut', [{ name: 'Cut (2)' }, { name: 'Cut 4' }])).toBe('Cut 5');
  });
});

test.describe('workspace store: features', () => {
  const ok = (key: string, maxX: number): BuildSummary => ({
    id: '',
    key,
    state: 'ok',
    volumeMm3: 1e9,
    areaMm2: 6e6,
    bounds: { min: [0, 0, 0], max: [maxX, 1000, 1000] },
  });

  function addBox(store: ReturnType<typeof createCadStore>, params: Record<string, number> = {}) {
    store.getState().startDraft('box');
    for (const [k, v] of Object.entries(params)) store.getState().setDraftParam(k, v);
    const result = store.getState().commitDraft();
    if (!result.ok) throw new Error(result.error);
    return result.id;
  }

  test('creating a box: form first, then a named, selected feature waiting for its solid', () => {
    const store = createCadStore({ compact: true });
    store.getState().startDraft('box');
    const s = store.getState();
    expect(s.activeTool).toBe('box');
    expect(s.draft?.params).toEqual({ ...FEATURE_INFO.box.defaults, x: 0 });
    expect(s.panels.inspector).toBe(true);

    store.getState().setDraftParam('length', 12000);
    store.getState().setDraftParam('nonsense', 1);
    const result = store.getState().commitDraft();
    expect(result.ok).toBe(true);
    const after = store.getState();
    expect(after.features).toHaveLength(1);
    expect(after.features[0]).toMatchObject({ name: 'Box 1', type: 'box', visible: true, params: { length: 12000 } });
    expect(after.selection).toEqual({ kind: 'feature', id: after.features[0].id });
    expect(after.featureStatus[after.features[0].id]).toEqual({ state: 'building', lastOk: undefined });
    expect(after.draft).toBeNull();
    expect(after.activeTool).toBe('select');
    expect(after.fitPending).toBe(true);
  });

  test('a new feature is placed just past the model, not on top of it', () => {
    const store = createCadStore();
    const id = addBox(store);
    const key = featureKey(store.getState().features[0]);
    store.getState().applyBuild([{ ...ok(key, 12000), id }], [], []);
    expect(placementX(store.getState().featureStatus)).toBe(12500);
    store.getState().startDraft('box');
    expect(store.getState().draft?.params.x).toBe(12500);
    // A cylinder is placed by its centre: its radius is added so its side keeps the same 500 mm gap.
    store.getState().startDraft('cylinder');
    expect(store.getState().draft?.params.x).toBe(13000);
    expect(13000 - Number(FEATURE_INFO.cylinder.defaults.radius) - 12000).toBe(500);
  });

  test('invalid edits are refused and leave the feature as it was', () => {
    const store = createCadStore();
    const id = addBox(store);
    const before = store.getState().features[0];
    const result = store.getState().updateFeatureParam(id, 'width', -5);
    expect(result).toEqual({ ok: false, error: 'Width (Y) must be between 0.1 mm and 10,00,000 mm.' });
    expect(store.getState().features[0]).toBe(before);
    store.getState().startDraft('box');
    store.getState().setDraftParam('height', 0);
    expect(store.getState().commitDraft()).toEqual({ ok: false, error: 'Height (Z) must be between 0.1 mm and 10,00,000 mm.' });
  });

  test('build results update status; stale ones are ignored; errors keep the last good solid', () => {
    const store = createCadStore();
    const id = addBox(store);
    const key1 = featureKey(store.getState().features[0]);
    store.getState().applyBuild([{ ...ok(key1, 2000), id }], [], []);
    expect(store.getState().featureStatus[id]).toMatchObject({ state: 'ok', key: key1 });

    store.getState().updateFeatureParam(id, 'length', 5000);
    const key2 = featureKey(store.getState().features[0]);
    expect(store.getState().featureStatus[id]).toMatchObject({ state: 'building', lastOk: { key: key1 } });

    // A late reply for the old values must not overwrite the newer edit.
    store.getState().applyBuild([{ ...ok(key1, 2000), id }], [], []);
    expect(store.getState().featureStatus[id].state).toBe('building');

    store.getState().applyBuild([{ id, key: key2, state: 'error', code: 'KERNEL_EXCEPTION', message: 'nope' }], [], []);
    expect(store.getState().featureStatus[id]).toMatchObject({ state: 'error', message: 'nope', lastOk: { key: key1 } });
  });

  test('setting values back to what built restores the result without a rebuild', () => {
    const store = createCadStore();
    const id = addBox(store);
    const key1 = featureKey(store.getState().features[0]);
    store.getState().applyBuild([{ ...ok(key1, 2000), id }], [], []);
    store.getState().updateFeatureParam(id, 'length', 5000);
    store.getState().updateFeatureParam(id, 'length', FEATURE_INFO.box.defaults.length);
    expect(store.getState().featureStatus[id].state).toBe('building');
    store.getState().applyBuild([], [], [id]);
    expect(store.getState().featureStatus[id]).toMatchObject({ state: 'ok', key: key1 });
  });

  test('rename, hide and delete', () => {
    const store = createCadStore();
    const id = addBox(store);
    expect(store.getState().renameFeature(id, '   ')).toEqual({ ok: false, error: 'A feature needs a name.' });
    expect(store.getState().renameFeature(id, '  Chamber A ').ok).toBe(true);
    expect(store.getState().features[0].name).toBe('Chamber A');

    store.getState().setFeatureVisible(id, false);
    expect(store.getState().selection).toBeNull();
    store.getState().select({ kind: 'feature', id });
    expect(store.getState().selection).toBeNull();
    store.getState().setFeatureVisible(id, true);
    store.getState().select({ kind: 'feature', id });

    store.getState().removeFeature(id);
    expect(store.getState().features).toEqual([]);
    expect(store.getState().featureStatus).toEqual({});
    expect(store.getState().selection).toBeNull();
  });

  test('a model is limited to the most features KashForge handles', () => {
    const store = createCadStore();
    for (let i = 0; i < MAX_FEATURES; i++) addBox(store);
    store.getState().startDraft('box');
    const result = store.getState().commitDraft();
    expect(result.ok).toBe(false);
    expect(store.getState().features).toHaveLength(MAX_FEATURES);
  });
});
