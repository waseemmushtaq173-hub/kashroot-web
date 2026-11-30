/**
 * KashForge's geometry, computed by the real OpenCASCADE build that the
 * browser loads (replicad-opencascadejs 1.2.1), run here in Node: exact
 * volumes and areas, meshes, validity checks, the evaluator's cache and how
 * kernel failures are reported. Pure: no browser.
 * Run: npx playwright test tests/cad-kernel.spec.ts
 */
import { statSync } from 'node:fs';
import { createRequire } from 'node:module';

import { expect, test } from '@playwright/test';

import { CHAMBER_DEFAULTS, panelVolumeMm3 } from '@/features/cad/documents/chamber';
import { STORE_DEFAULTS, storeVolumeMm3, type StoreParams } from '@/features/cad/documents/store';
import type { Feature } from '@/features/cad/documents/features';
import type { Shape3D } from 'replicad';
import { Evaluator } from '@/features/cad/engine/evaluator';
import { checkWallFits, edgeRule, isValidShape, makeFeatureShape, meshTolerances, type Kernel } from '@/features/cad/engine/geometry';
import { WASM_BYTES, transferablesOf, type FeatureResult } from '@/features/cad/engine/protocol';

let kernel: Kernel;

test.beforeAll(async () => {
  const opencascade = (await import('replicad-opencascadejs')).default;
  const replicad = await import('replicad');
  const oc = await opencascade();
  replicad.setOC(oc);
  kernel = { replicad, oc };
});

const box = (id: string, length: number, width: number, height: number, x = 0, y = 0, z = 0): Feature => ({
  id,
  name: id,
  visible: true,
  type: 'box',
  params: { length, width, height, x, y, z },
});

const cylinder = (id: string, radius: number, height: number, x = 0, y = 0, z = 0): Feature => ({
  id,
  name: id,
  visible: true,
  type: 'cylinder',
  params: { radius, height, x, y, z },
});

function ok(result: FeatureResult | undefined) {
  if (!result || result.state !== 'ok') throw new Error(`expected an ok result, got ${JSON.stringify(result)}`);
  return result;
}

test('the WASM size used for download progress matches the installed file', () => {
  const require = createRequire(__filename);
  const wasm = require.resolve('replicad-opencascadejs/wasm');
  expect(statSync(wasm).size).toBe(WASM_BYTES);
});

test('a 12 × 8 × 5 m cold-store chamber has exactly 480 m³ and 392 m²', () => {
  const evaluator = new Evaluator(kernel);
  const r = ok(evaluator.build([box('chamber', 12000, 8000, 5000)]).results[0]);
  expect(r.volumeMm3).toBeCloseTo(480e9, -1);
  expect(r.areaMm2).toBeCloseTo(392e6, -1);
  expect(r.bounds).toEqual({ min: [0, 0, 0], max: [12000, 8000, 5000] });
  // Six faces, two triangles each; twelve edges drawn as line segments.
  expect(r.mesh.indices.length / 3).toBe(12);
  expect(r.mesh.faceGroups.length / 3).toBe(6);
  expect(r.mesh.edges.length / 6).toBe(12);
  expect(r.mesh.normals.length).toBe(r.mesh.positions.length);
  expect(r.mesh.positions).toBeInstanceOf(Float32Array);
  expect(r.mesh.indices).toBeInstanceOf(Uint32Array);
  evaluator.dispose();
});

test('a box placed away from the origin starts at its corner', () => {
  const evaluator = new Evaluator(kernel);
  const r = ok(evaluator.build([box('b', 1000, 2000, 3000, -500, 250, 100)]).results[0]);
  expect(r.bounds).toEqual({ min: [-500, 250, 100], max: [500, 2250, 3100] });
  evaluator.dispose();
});

test('a cylinder has volume πr²h and stands on its base centre', () => {
  const evaluator = new Evaluator(kernel);
  const r = ok(evaluator.build([cylinder('c', 500, 2000, 1000, 2000, 300)]).results[0]);
  expect(Math.abs(r.volumeMm3 / (Math.PI * 500 ** 2 * 2000) - 1)).toBeLessThan(1e-9);
  expect(Math.abs(r.areaMm2 / (2 * Math.PI * 500 * 2000 + 2 * Math.PI * 500 ** 2) - 1)).toBeLessThan(1e-9);
  const { min, max } = r.bounds;
  [500, 1500, 300].forEach((v, i) => expect(min[i]).toBeCloseTo(v, 3));
  [1500, 2500, 2300].forEach((v, i) => expect(max[i]).toBeCloseTo(v, 3));
  evaluator.dispose();
});

test('mesh size stays bounded from a 10 mm pin to a 100 m tank', () => {
  const evaluator = new Evaluator(kernel);
  const out = evaluator.build([cylinder('pin', 5, 10), cylinder('tank', 50_000, 20_000, 200_000)]);
  for (const r of out.results.map(ok)) {
    const triangles = r.mesh.indices.length / 3;
    expect(triangles, r.id).toBeGreaterThan(50);
    expect(triangles, r.id).toBeLessThan(2000);
  }
  expect(meshTolerances({ min: [0, 0, 0], max: [10, 10, 10] }).tolerance).toBe(0.01);
  expect(meshTolerances({ min: [0, 0, 0], max: [1e6, 1e6, 1e6] }).tolerance).toBe(100);
  evaluator.dispose();
});

test('OpenCASCADE confirms the solids are valid', () => {
  for (const f of [box('b', 12000, 8000, 5000), cylinder('c', 500, 1000)]) {
    const shape = makeFeatureShape(kernel, f);
    expect(isValidShape(kernel, shape), f.id).toBe(true);
    shape.delete();
  }
});

test('rebuilds only what changed, and frees solids of removed features', () => {
  const evaluator = new Evaluator(kernel);
  const a = box('a', 1000, 1000, 1000);
  const b = cylinder('b', 200, 400, 2000);
  expect(evaluator.build([a, b]).results.map((r) => r.id)).toEqual(['a', 'b']);

  const same = evaluator.build([{ ...a, name: 'renamed', visible: false }, b]);
  expect(same.results).toEqual([]);
  expect(same.unchanged).toEqual(['a', 'b']);

  const changed = evaluator.build([a, { ...b, params: { ...b.params, radius: 300 } } as Feature]);
  expect(changed.results.map((r) => r.id)).toEqual(['b']);
  expect(changed.unchanged).toEqual(['a']);

  const removed = evaluator.build([a]);
  expect(removed.removed).toEqual(['b']);
  expect(evaluator.size).toBe(1);
  evaluator.dispose();
  expect(evaluator.size).toBe(0);
});

test('values outside the limits are refused before the kernel sees them, and other features still build', () => {
  const evaluator = new Evaluator(kernel);
  const out = evaluator.build([box('bad', 0, 1000, 1000), box('nan', Number.NaN, 1, 1), box('good', 1000, 1000, 1000)]);
  const byId = Object.fromEntries(out.results.map((r) => [r.id, r]));
  expect(byId.bad).toMatchObject({ state: 'error', code: 'INVALID_PARAMS' });
  expect(byId.nan).toMatchObject({ state: 'error', code: 'INVALID_PARAMS' });
  expect(byId.good.state).toBe('ok');
  evaluator.dispose();
});

test('a real OpenCASCADE failure becomes a readable error, and the last good solid is kept', () => {
  // A kernel whose cylinder call fails inside OpenCASCADE itself (a negative radius it refuses).
  let fail = false;
  const failing: Kernel = {
    oc: kernel.oc,
    replicad: { ...kernel.replicad, makeCylinder: (...args: Parameters<typeof kernel.replicad.makeCylinder>) => kernel.replicad.makeCylinder(fail ? -1 : args[0], args[1], args[2], args[3]) },
  };
  const evaluator = new Evaluator(failing);
  const good = cylinder('c', 500, 1000);
  expect(evaluator.build([good]).results[0].state).toBe('ok');

  fail = true;
  const taller = { ...good, params: { ...good.params, height: 2000 } } as Feature;
  const result = evaluator.build([taller]).results[0];
  expect(result).toMatchObject({ state: 'error', code: 'KERNEL_EXCEPTION' });
  if (result.state === 'error') {
    expect(result.message).toMatch(/^OpenCASCADE could not build this shape/);
    expect(result.message).not.toContain('[object');
  }
  // The good solid is still held: going back to the values that worked needs no rebuild.
  expect(evaluator.size).toBe(1);
  expect(evaluator.build([good]).unchanged).toEqual(['c']);
  evaluator.dispose();
});

test('results list every buffer for transfer to the main thread', () => {
  const evaluator = new Evaluator(kernel);
  const out = evaluator.build([box('a', 100, 100, 100), box('bad', 0, 1, 1)]);
  expect(transferablesOf(out.results)).toHaveLength(5);
  evaluator.dispose();
});

test('the wall rule counts two walls across, one along an open side', () => {
  const b = { min: [0, 0, 0] as [number, number, number], max: [1000, 400, 300] as [number, number, number] };
  expect(() => checkWallFits(b, 149, 'none')).not.toThrow();
  expect(() => checkWallFits(b, 150, 'none')).toThrow('it must be thinner than 150 mm');
  // Open at the top: still two walls across Y (400 mm wide), but only a floor along Z.
  expect(() => checkWallFits({ min: [0, 0, 0], max: [1000, 1000, 300] }, 299, 'top')).not.toThrow();
  expect(() => checkWallFits({ min: [0, 0, 0], max: [1000, 1000, 300] }, 300, 'top')).toThrow('thinner than 300 mm');
});

test.describe('operations on real OpenCASCADE solids', () => {
  const m3 = (mm3: number) => mm3 / 1e9;
  const op = (id: string, opName: 'union' | 'cut' | 'intersect', target: string, tools: string[]): Feature => ({
    id, name: id, visible: true, type: 'boolean', params: { op: opName, target, tools },
  });
  const shell = (id: string, target: string, thickness: number, open: 'none' | 'top' | 'front' = 'none'): Feature => ({
    id, name: id, visible: true, type: 'shell', params: { target, thickness, open },
  });
  const move = (id: string, target: string, dx: number, dy: number, dz: number, rotateZ: number): Feature => ({
    id, name: id, visible: true, type: 'transform', params: { target, dx, dy, dz, rotateZ },
  });
  const byId = (results: FeatureResult[]) => Object.fromEntries(results.map((r) => [r.id, r]));

  test('a 12 × 8 × 5 m chamber hollowed with 100 mm walls, then a 1.2 × 2.4 m door cut through the front wall', () => {
    const evaluator = new Evaluator(kernel);
    const model = [
      box('room', 12000, 8000, 5000),
      shell('walls', 'room', 100),
      // The door cutter starts on the inner floor (z = 100) and passes through the 100 mm front wall.
      box('door', 1200, 250, 2400, 5400, -100, 100),
      op('opening', 'cut', 'walls', ['door']),
    ];
    const r = byId(evaluator.build(model).results);
    // Walls, floor and roof: outer box minus the inner 11.8 × 7.8 × 4.8 m void.
    expect(m3(ok(r.walls).volumeMm3)).toBeCloseTo(480 - 11.8 * 7.8 * 4.8, 6);
    expect(ok(r.walls).bounds).toEqual({ min: [0, 0, 0], max: [12000, 8000, 5000] });
    // The opening removes 1.2 × 0.1 × 2.4 m of wall.
    expect(m3(ok(r.opening).volumeMm3)).toBeCloseTo(480 - 11.8 * 7.8 * 4.8 - 1.2 * 0.1 * 2.4, 6);
    expect(evaluator.size).toBe(4);
    evaluator.dispose();
  });

  test('an open-top shell keeps the outer size and drops the top face', () => {
    const evaluator = new Evaluator(kernel);
    const r = byId(evaluator.build([box('bin', 12000, 8000, 5000), shell('open', 'bin', 100, 'top')]).results);
    expect(m3(ok(r.open).volumeMm3)).toBeCloseTo(480 - 11.8 * 7.8 * 4.9, 6);
    evaluator.dispose();
  });

  test('a closed cylindrical tank hollows to πr²h minus the inner cylinder', () => {
    const evaluator = new Evaluator(kernel);
    const r = byId(evaluator.build([cylinder('tank', 500, 1000), shell('wall', 'tank', 50)]).results);
    const expected = Math.PI * (500 ** 2 * 1000 - 450 ** 2 * 900);
    expect(Math.abs(ok(r.wall).volumeMm3 / expected - 1)).toBeLessThan(1e-6);
    evaluator.dispose();
  });

  test('union joins, intersect keeps the overlap, and the inputs are left untouched', () => {
    const evaluator = new Evaluator(kernel);
    const r = byId(
      evaluator.build([
        box('a', 1000, 1000, 1000),
        box('b', 1000, 1000, 1000, 1000),
        op('joined', 'union', 'a', ['b']),
        box('c', 1000, 1000, 1000),
        box('d', 1000, 1000, 1000, 500, 500, 500),
        op('common', 'intersect', 'c', ['d']),
      ]).results,
    );
    expect(m3(ok(r.joined).volumeMm3)).toBeCloseTo(2, 9);
    expect(ok(r.joined).bounds).toEqual({ min: [0, 0, 0], max: [2000, 1000, 1000] });
    // Touching faces are merged into one by OCCT's clean-up, so the union is a plain 6-faced box.
    expect(ok(r.joined).mesh.faceGroups.length / 3).toBe(6);
    expect(m3(ok(r.common).volumeMm3)).toBeCloseTo(0.125, 9);
    expect(m3(ok(r.a).volumeMm3)).toBeCloseTo(1, 9);
    evaluator.dispose();
  });

  test('move turns about the footprint centre, then shifts, keeping the volume', () => {
    const evaluator = new Evaluator(kernel);
    const r = byId(evaluator.build([box('rack', 2000, 1000, 1000), move('moved', 'rack', 1000, 0, 250, 90)]).results);
    const moved = ok(r.moved);
    expect(m3(moved.volumeMm3)).toBeCloseTo(2, 9);
    const expected = { min: [1500, -500, 250], max: [2500, 1500, 1250] };
    moved.bounds.min.forEach((v, i) => expect(v).toBeCloseTo(expected.min[i], 6));
    moved.bounds.max.forEach((v, i) => expect(v).toBeCloseTo(expected.max[i], 6));
    // The input is cloned, never moved itself.
    expect(ok(r.rack).bounds).toEqual({ min: [0, 0, 0], max: [2000, 1000, 1000] });
    evaluator.dispose();
  });

  test('editing an input rebuilds everything built from it, and nothing else', () => {
    const evaluator = new Evaluator(kernel);
    const model = [box('room', 12000, 8000, 5000), shell('walls', 'room', 100), box('other', 1000, 1000, 1000, 20000)];
    evaluator.build(model);
    const taller = [box('room', 12000, 8000, 6000), model[1], model[2]];
    const out = evaluator.build(taller);
    expect(out.results.map((r) => r.id)).toEqual(['room', 'walls']);
    expect(out.unchanged).toEqual(['other']);
    expect(m3(ok(out.results[1]).volumeMm3)).toBeCloseTo(576 - 11.8 * 7.8 * 5.8, 6);
    evaluator.dispose();
  });

  test('failures say what went wrong, and what was built from a failed input says which one', () => {
    const evaluator = new Evaluator(kernel);
    const r = byId(
      evaluator.build([
        box('small', 100, 100, 100),
        { ...shell('tooThick', 'small', 80), name: 'Shell 1' },
        box('tool', 10, 10, 10),
        op('afterwards', 'cut', 'tooThick', ['tool']),
        box('x', 100, 100, 100),
        box('far', 100, 100, 100, 5000),
        op('apart', 'intersect', 'x', ['far']),
        cylinder('c', 500, 1000),
        shell('side', 'c', 50, 'front'),
        box('covered', 100, 100, 100),
        box('cover', 1000, 1000, 1000, -500, -500, -500),
        op('nothingLeft', 'cut', 'covered', ['cover']),
      ]).results,
    );
    expect(r.tooThick).toMatchObject({ state: 'error' });
    if (r.tooThick.state === 'error') expect(r.tooThick.message).toBe('A 80 mm wall is too thick for this solid: it must be thinner than 50 mm to leave room inside.');
    expect(r.afterwards).toEqual({ id: 'afterwards', key: expect.any(String), state: 'error', code: 'INPUT_FAILED', message: 'Needs Shell 1, which could not be built.' });
    expect(r.apart).toMatchObject({ state: 'error', code: 'OPERATION_FAILED', message: 'These solids do not overlap, so Intersect has nothing to keep.' });
    expect(r.side).toMatchObject({ state: 'error', code: 'OPERATION_FAILED', message: 'This solid has no flat face on its front side to leave open.' });
    expect(r.nothingLeft).toMatchObject({ state: 'error', code: 'OPERATION_FAILED', message: 'Nothing is left: the tools cover the whole target.' });
    evaluator.dispose();
  });
});

test.describe('sketches, extrude and revolve on real OpenCASCADE geometry', () => {
  type SketchP = Extract<Feature, { type: 'sketch' }>['params'];
  const sketch = (id: string, params: SketchP): Feature => ({ id, name: id, visible: true, type: 'sketch', params });
  const extrude = (id: string, target: string, distance: number, direction: 'normal' | 'reverse' | 'both' = 'normal'): Feature => ({
    id, name: id, visible: true, type: 'extrude', params: { target, distance, direction },
  });
  const revolve = (id: string, target: string, axis: 'u' | 'v', angle: number): Feature => ({ id, name: id, visible: true, type: 'revolve', params: { target, axis, angle } });
  const rectOn = (plane: 'XY' | 'XZ' | 'YZ', offset: number, u: number, v: number, width: number, height: number, cornerRadius = 0): SketchP => ({
    plane, offset, profile: 'rectangle', u, v, width, height, cornerRadius,
  });
  const run = (model: Feature[]) => {
    const evaluator = new Evaluator(kernel);
    const r = Object.fromEntries(evaluator.build(model).results.map((x) => [x.id, x]));
    evaluator.dispose();
    return r;
  };
  const expectBounds = (actual: { min: readonly number[]; max: readonly number[] }, min: number[], max: number[]) => {
    min.forEach((v, i) => expect(actual.min[i], `min[${i}]`).toBeCloseTo(v, 6));
    max.forEach((v, i) => expect(actual.max[i], `max[${i}]`).toBeCloseTo(v, 6));
  };

  test('a sketch on its own is a face with an area and no volume', () => {
    const r = run([sketch('s', rectOn('XY', 0, 0, 0, 2000, 1000, 100))]);
    const face = ok(r.s);
    expect(face.volumeMm3).toBe(0);
    // Rounded corners take (4 − π)·r² off the rectangle.
    expect(face.areaMm2).toBeCloseTo(2000 * 1000 - (4 - Math.PI) * 100 ** 2, 3);
    expect(face.mesh.indices.length).toBeGreaterThan(0);
  });

  test('extrude goes along each plane\'s normal, its reverse, or both ways', () => {
    const r = run([
      sketch('xy', rectOn('XY', 500, 10, 20, 200, 100)), extrude('eXY', 'xy', 50),
      sketch('xz', rectOn('XZ', 500, 10, 20, 200, 100)), extrude('eXZ', 'xz', 50),
      sketch('xzr', rectOn('XZ', 500, 10, 20, 200, 100)), extrude('eXZr', 'xzr', 50, 'reverse'),
      sketch('yz', rectOn('YZ', 500, 10, 20, 200, 100)), extrude('eYZb', 'yz', 50, 'both'),
    ]);
    expectBounds(ok(r.eXY).bounds, [10, 20, 500], [210, 120, 550]);
    expectBounds(ok(r.eXZ).bounds, [10, 450, 20], [210, 500, 120]); // the XZ normal is −Y
    expectBounds(ok(r.eXZr).bounds, [10, 500, 20], [210, 550, 120]);
    expectBounds(ok(r.eYZb).bounds, [475, 10, 20], [525, 210, 120]);
    for (const id of ['eXY', 'eXZ', 'eXZr', 'eYZb']) expect(ok(r[id]).volumeMm3, id).toBeCloseTo(200 * 100 * 50, 3);
  });

  test('an L-shaped floor plan and a circle extrude to the right volumes', () => {
    const r = run([
      sketch('L', { plane: 'XY', offset: 0, profile: 'polygon', points: [0, 0, 12000, 0, 12000, 4000, 5000, 4000, 5000, 9000, 0, 9000] }),
      extrude('room', 'L', 5000),
      sketch('c', { plane: 'XY', offset: 0, profile: 'circle', u: 20000, v: 0, radius: 300 }),
      extrude('column', 'c', 6000),
    ]);
    expect(ok(r.room).volumeMm3 / 1e9).toBeCloseTo((12 * 4 + 5 * 5) * 5, 6);
    expect(Math.abs(ok(r.column).volumeMm3 / (Math.PI * 300 ** 2 * 6000) - 1)).toBeLessThan(1e-9);
  });

  test('revolve turns a profile about its plane\'s axis, fully or partly', () => {
    const r = run([
      sketch('ring', rectOn('XZ', 0, 100, 0, 100, 300)), revolve('full', 'ring', 'v', 360),
      sketch('quarter', rectOn('XZ', 0, 100, 0, 100, 300)), revolve('part', 'quarter', 'v', 90),
    ]);
    expect(Math.abs(ok(r.full).volumeMm3 / (Math.PI * (200 ** 2 - 100 ** 2) * 300) - 1)).toBeLessThan(1e-9);
    expectBounds(ok(r.full).bounds, [-200, -200, 0], [200, 200, 300]);
    expect(Math.abs(ok(r.part).volumeMm3 / (Math.PI * (200 ** 2 - 100 ** 2) * 300 / 4) - 1)).toBeLessThan(1e-9);
  });

  test('a profile crossing the axis is refused before OpenCASCADE fails on it', () => {
    const r = run([sketch('bad', rectOn('XZ', 0, -50, 0, 100, 300)), revolve('spun', 'bad', 'v', 360)]);
    expect(r.spun).toMatchObject({ state: 'error', code: 'OPERATION_FAILED' });
    if (r.spun.state === 'error') expect(r.spun.message).toMatch(/crosses the axis line \(U = 0\)/);
  });

  test('editing a sketch rebuilds the solid made from it', () => {
    const evaluator = new Evaluator(kernel);
    const model = [sketch('s', rectOn('XY', 0, 0, 0, 1000, 1000)), extrude('e', 's', 500)];
    evaluator.build(model);
    const wider = [sketch('s', rectOn('XY', 0, 0, 0, 3000, 1000)), model[1]];
    const out = evaluator.build(wider);
    expect(out.results.map((x) => x.id)).toEqual(['s', 'e']);
    expect(ok(out.results[1]).volumeMm3).toBeCloseTo(3000 * 1000 * 500, 3);
    evaluator.dispose();
  });
});

test.describe('fillet and chamfer on real OpenCASCADE geometry', () => {
  type Rule = 'vertical' | 'horizontal' | 'top' | 'bottom' | 'all';
  const fillet = (id: string, target: string, radius: number, edges: Rule = 'vertical'): Feature => ({ id, name: id, visible: true, type: 'fillet', params: { target, radius, edges } });
  const chamfer = (id: string, target: string, distance: number, edges: Rule = 'vertical'): Feature => ({ id, name: id, visible: true, type: 'chamfer', params: { target, distance, edges } });
  const run = (model: Feature[]) => {
    const evaluator = new Evaluator(kernel);
    const r = Object.fromEntries(evaluator.build(model).results.map((x) => [x.id, x]));
    evaluator.dispose();
    return r;
  };
  const close = (actual: number, expected: number, rel = 1e-9) => expect(Math.abs(actual / expected - 1), `${actual} vs ${expected}`).toBeLessThan(rel);
  /** The corner a fillet of radius r removes from a right angle: a square minus a quarter circle. */
  const spandrel = (r: number) => (1 - Math.PI / 4) * r * r;

  test('edge rules name the right edges, and never a cylinder\'s seam', () => {
    const count = (shape: Shape3D, rule: Rule) => {
      const { test: keep, dispose } = edgeRule(kernel, shape, rule);
      let n = 0;
      for (const edge of shape.edges) {
        if (keep(edge)) n += 1;
        edge.delete();
      }
      dispose();
      return n;
    };
    const b = makeFeatureShape(kernel, box('b', 1000, 2000, 3000, 0, 0, 500)) as Shape3D;
    expect(['vertical', 'horizontal', 'top', 'bottom', 'all'].map((rule) => count(b, rule as Rule))).toEqual([4, 8, 4, 4, 12]);
    const c = makeFeatureShape(kernel, cylinder('c', 500, 1000)) as Shape3D;
    expect(['vertical', 'horizontal', 'top', 'bottom', 'all'].map((rule) => count(c, rule as Rule))).toEqual([0, 2, 1, 1, 2]);
    b.delete();
    c.delete();
  });

  test('rounded and bevelled corners remove exactly what geometry says', () => {
    const r = run([
      box('a', 1000, 1000, 1000), fillet('fa', 'a', 100),
      box('b', 1000, 1000, 1000, 2000), chamfer('cb', 'b', 100),
      box('c', 1000, 1000, 1000, 4000), chamfer('cc', 'c', 50, 'top'),
      cylinder('d', 500, 1000, 7000), fillet('fd', 'd', 50, 'horizontal'),
    ]);
    close(ok(r.fa).volumeMm3, 1e9 - 4 * spandrel(100) * 1000);
    close(ok(r.cb).volumeMm3, 1e9 - 4 * (100 * 100) / 2 * 1000);
    // Four bevelled top edges overlap at the four corners in pyramids of 50³/3.
    close(ok(r.cc).volumeMm3, 1e9 - 4 * (50 * 50) / 2 * 1000 + (4 * 50 ** 3) / 3);
    // Both circular edges: Pappus, with the removed corner's centroid r·(5/6 − π/4)/(1 − π/4) in from the corner.
    const inset = (50 * (5 / 6 - Math.PI / 4)) / (1 - Math.PI / 4);
    close(ok(r.fd).volumeMm3, Math.PI * 500 ** 2 * 1000 - 2 * spandrel(50) * 2 * Math.PI * (500 - inset));
    // Rounding never makes a solid bigger (to within floating-point noise).
    for (let i = 0; i < 3; i++) {
      expect(ok(r.fa).bounds.min[i]).toBeCloseTo(ok(r.a).bounds.min[i], 6);
      expect(ok(r.fa).bounds.max[i]).toBeCloseTo(ok(r.a).bounds.max[i], 6);
    }
  });

  test('inside corners gain material: an L-shaped room and a hollow chamber', () => {
    const r = run([
      { id: 'L', name: 'L', visible: true, type: 'sketch', params: { plane: 'XY', offset: 0, profile: 'polygon', points: [0, 0, 1000, 0, 1000, 400, 400, 400, 400, 1000, 0, 1000] } },
      { id: 'room', name: 'room', visible: true, type: 'extrude', params: { target: 'L', distance: 500, direction: 'normal' } },
      fillet('rounded', 'room', 100),
      box('chamber', 1000, 1000, 1000, 3000), { id: 'hollow', name: 'hollow', visible: true, type: 'shell', params: { target: 'chamber', thickness: 100, open: 'none' } },
      fillet('coved', 'hollow', 50),
    ]);
    // Five outside corners lose a spandrel each, the one inside corner gains one.
    close(ok(r.rounded).volumeMm3, 0.64e6 * 500 - (5 - 1) * spandrel(100) * 500);
    // Four outer corners (1 m tall) lose; the four corners inside the 800 mm cavity gain.
    close(ok(r.coved).volumeMm3, 1e9 - 800 ** 3 - 4 * spandrel(50) * 1000 + 4 * spandrel(50) * 800, 1e-7);
  });

  test('too big, or no such edges, says so in words', () => {
    const r = run([
      box('a', 1000, 1000, 1000), fillet('throws', 'a', 500, 'all'),
      box('b', 1000, 1000, 1000, 2000), fillet('broken', 'b', 600, 'all'), // OCCT returns an invalid solid for this one
      box('c', 1000, 1000, 1000, 4000), chamfer('bevel', 'c', 600, 'vertical'),
      cylinder('d', 500, 1000, 7000), fillet('seam', 'd', 50, 'vertical'),
    ]);
    for (const id of ['throws', 'broken']) {
      expect(r[id], id).toMatchObject({ state: 'error', code: 'OPERATION_FAILED' });
      if (r[id].state === 'error') expect(r[id].message).toMatch(/^A 500 mm fillet is too big|^A 600 mm fillet is too big/);
    }
    expect(r.bevel).toMatchObject({ state: 'error', code: 'OPERATION_FAILED', message: expect.stringMatching(/^A 600 mm chamfer is too big for these edges/) });
    expect(r.seam).toMatchObject({ state: 'error', code: 'OPERATION_FAILED', message: 'd has no vertical edges to round.' });
  });

  test('changing the radius rebuilds only the fillet', () => {
    const evaluator = new Evaluator(kernel);
    evaluator.build([box('a', 1000, 1000, 1000), fillet('f', 'a', 100)]);
    const out = evaluator.build([box('a', 1000, 1000, 1000), fillet('f', 'a', 200)]);
    expect(out.results.map((x) => x.id)).toEqual(['f']);
    close(ok(out.results[0]).volumeMm3, 1e9 - 4 * spandrel(200) * 1000);
    evaluator.dispose();
  });
});

test.describe('measuring between bodies with OpenCASCADE', () => {
  const evaluator = () => new Evaluator(kernel);
  const sketchXY = (id: string, z: number): Feature => ({
    id, name: id, visible: true, type: 'sketch', params: { plane: 'XY', offset: z, profile: 'rectangle', u: 0, v: 0, width: 1000, height: 1000, cornerRadius: 0 },
  });

  test('a gap is the shortest distance, with the two closest points', () => {
    const e = evaluator();
    e.build([box('a', 1000, 1000, 1000), box('b', 1000, 1000, 1000, 2500), box('c', 700, 600, 1000, 1300, 1400), cylinder('d', 500, 1000, 3000)]);
    const ab = e.measure('a', 'b');
    expect(ab).toMatchObject({ ok: true, contact: 'apart', distanceMm: 1500, overlapMm3: 0, inner: null });
    if (ab.ok) expect(ab.pointB[0] - ab.pointA[0]).toBeCloseTo(1500, 9);
    // Corner to corner, diagonally: √(300² + 400²) = 500.
    expect(e.measure('a', 'c')).toMatchObject({ ok: true, contact: 'apart', pointA: [1000, 1000, expect.any(Number)] });
    const ac = e.measure('a', 'c');
    if (ac.ok) expect(ac.distanceMm).toBeCloseTo(500, 9);
    // A box face to a curved cylinder side.
    const ad = e.measure('a', 'd');
    if (ad.ok) expect(ad.distanceMm).toBeCloseTo(1500, 9);
    e.dispose();
  });

  test('touching, overlapping and inside are told apart by the shared volume', () => {
    const e = evaluator();
    e.build([
      box('a', 1000, 1000, 1000), box('touch', 1000, 1000, 1000, 1000),
      box('half', 1000, 1000, 1000, 500), box('inner', 600, 600, 600, 200, 200, 200),
    ]);
    expect(e.measure('a', 'touch')).toMatchObject({ ok: true, contact: 'touching', distanceMm: 0, overlapMm3: 0 });
    const half = e.measure('a', 'half');
    expect(half).toMatchObject({ ok: true, contact: 'overlapping', distanceMm: 0 });
    if (half.ok) expect(half.overlapMm3!).toBeCloseTo(0.5e9, 0);
    expect(e.measure('a', 'inner')).toMatchObject({ ok: true, contact: 'inside', inner: 'b' });
    expect(e.measure('inner', 'a')).toMatchObject({ ok: true, contact: 'inside', inner: 'a' });
    e.dispose();
  });

  test('sketches are measured too, without an overlap volume; bad requests say why', () => {
    const e = evaluator();
    e.build([sketchXY('s', 0), box('b', 1000, 1000, 500, -500, -500, 300)]);
    const sb = e.measure('s', 'b');
    expect(sb).toMatchObject({ ok: true, contact: 'apart', overlapMm3: null });
    if (sb.ok) expect(sb.distanceMm).toBeCloseTo(300, 9);
    expect(e.measure('b', 'b')).toEqual({ ok: false, a: 'b', b: 'b', message: 'Pick two different bodies.' });
    expect(e.measure('b', 'gone')).toEqual({ ok: false, a: 'b', b: 'gone', message: 'Both need to be built before they can be measured.' });
    e.dispose();
  });

  test('a measurement carries the keys of the shapes it measured', () => {
    const e = evaluator();
    const built = e.build([box('a', 1000, 1000, 1000), box('b', 1000, 1000, 1000, 2000)]).results;
    const r = e.measure('a', 'b');
    expect(r.ok && [r.keyA, r.keyB]).toEqual(built.map((x) => x.key));
    e.dispose();
  });
});

test.describe('cold-store chambers on real OpenCASCADE geometry', () => {
  const room = (id: string, over: Record<string, number> = {}): Feature => ({ id, name: id, visible: true, type: 'chamber', params: { ...CHAMBER_DEFAULTS, ...over } });
  const close = (actual: number, expected: number) => expect(Math.abs(actual / expected - 1), `${actual} vs ${expected}`).toBeLessThan(1e-9);

  test('the panels are one valid solid: the outline less the room and the door opening', () => {
    const evaluator = new Evaluator(kernel);
    const [r] = evaluator.build([room('c', { x: 1000, y: -500 })]).results;
    const panels = ok(r);
    close(panels.volumeMm3, panelVolumeMm3({ ...CHAMBER_DEFAULTS, x: 1000, y: -500 }));
    expect(panels.volumeMm3 / 1e9).toBeCloseTo(43.528, 6);
    expect(panels.bounds).toEqual({ min: [1000, -500, 0], max: [9200, 11_700, 6200] });
    evaluator.dispose();
  });

  test('no floor insulation and a door the full height still make a valid solid', () => {
    const evaluator = new Evaluator(kernel);
    const p = { floor: 0, doorHeight: 6000 };
    const [r] = evaluator.build([room('c', p)]).results;
    close(ok(r).volumeMm3, panelVolumeMm3({ ...CHAMBER_DEFAULTS, ...p }));
    evaluator.dispose();
  });

  test('the clearance to a chamber is measured to its panels', () => {
    const evaluator = new Evaluator(kernel);
    // A box 1.5 m beyond the chamber's right-hand panels (outer x max is 8,200 mm).
    evaluator.build([room('c'), box('b', 1000, 1000, 1000, 9700)]);
    const m = evaluator.measure('c', 'b');
    if (m.ok) expect(m.distanceMm).toBeCloseTo(1500, 9);
    expect(m).toMatchObject({ ok: true, contact: 'apart' });
    evaluator.dispose();
  });
});

test.describe('cold stores on real OpenCASCADE geometry', () => {
  const store = (id: string, over: Record<string, number | string> = {}): Feature => ({ id, name: id, visible: true, type: 'store', params: { ...STORE_DEFAULTS, ...over } as StoreParams });

  test('the building and its four chambers are one valid shape, with every panel counted', () => {
    const evaluator = new Evaluator(kernel);
    const [r] = evaluator.build([store('s')]).results;
    const built = ok(r);
    // Building: 28.3 × 18.3 × 8.15 − 28 × 18 × 8 − 3.6 × 4.5 × 0.15; chambers: 4 × 43.528.
    expect(Math.abs(built.volumeMm3 / storeVolumeMm3(STORE_DEFAULTS) - 1)).toBeLessThan(1e-9);
    expect(built.volumeMm3 / 1e9).toBeCloseTo(186.3735 + 4 * 43.528, 6);
    expect(built.bounds).toEqual({ min: [0, 0, 0], max: [28_300, 18_300, 8150] });
    evaluator.dispose();
  });

  test('a chamber in the store is the chamber turned to face the passage: measured from the outside', () => {
    const evaluator = new Evaluator(kernel);
    // Two chambers, one each side: a box in the passage, 1.8 m in from either chamber's door wall.
    const passageMid = 150 + 12_200 + 1800;
    evaluator.build([store('s', { count: 2 }), box('b', 10, 10, 10, passageMid - 5, 5000, 100)]);
    const m = evaluator.measure('s', 'b');
    if (m.ok) expect(m.distanceMm).toBeCloseTo(1800 - 5, 6);
    evaluator.dispose();
  });
});

test.describe('STEP export from the exact OpenCASCADE shapes', () => {
  test('writes every body by name in millimetres, and reads back to the same volume', async () => {
    const evaluator = new Evaluator(kernel);
    const model: Feature[] = [
      box('b', 1000, 2000, 3000),
      { id: 's', name: 's', visible: true, type: 'sketch', params: { plane: 'XZ', offset: 0, profile: 'rectangle', u: 100, v: 0, width: 100, height: 300, cornerRadius: 0 } },
      { id: 'r', name: 'r', visible: true, type: 'revolve', params: { target: 's', axis: 'v', angle: 360 } },
      { id: 'c', name: 'c', visible: true, type: 'chamber', params: { ...CHAMBER_DEFAULTS, x: 20_000 } },
      { id: 'st', name: 'st', visible: true, type: 'store', params: { ...STORE_DEFAULTS, x: 40_000 } as StoreParams },
    ];
    const built = Object.fromEntries(evaluator.build(model).results.map((x) => [x.id, x]));
    const out = await evaluator.exportStep([
      { id: 'b', name: 'Box 1' },
      { id: 'r', name: 'Revolve 1' },
      { id: 'c', name: 'Chamber 1' },
      { id: 'st', name: 'Cold store 1' },
    ]);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.bodies).toBe(4);
    const text = new TextDecoder().decode(out.bytes);
    expect(text.startsWith('ISO-10303-21;')).toBe(true);
    expect(text).toMatch(/MANIFOLD_SOLID_BREP/);
    expect(text).toMatch(/SI_UNIT\(\.MILLI\.,\.METRE\.\)/);
    for (const name of ['Box 1', 'Revolve 1', 'Chamber 1', 'Cold store 1']) expect(text).toContain(`'${name}'`);
    // Read back by OpenCASCADE's STEP reader: exactly the volume that was built.
    const back = (await kernel.replicad.importSTEP(new Blob([out.bytes]))) as Shape3D;
    const expected = ['b', 'r', 'c', 'st'].reduce((sum, id) => sum + ok(built[id]).volumeMm3, 0);
    expect(Math.abs(kernel.replicad.measureVolume(back) / expected - 1)).toBeLessThan(1e-9);
    back.delete();
    evaluator.dispose();
  });

  test('nothing built: says so', async () => {
    const evaluator = new Evaluator(kernel);
    expect(await evaluator.exportStep([{ id: 'none', name: 'x' }])).toEqual({ ok: false, message: 'Nothing is built to export yet.' });
    evaluator.dispose();
  });
});
