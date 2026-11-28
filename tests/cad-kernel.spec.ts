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

import type { Feature } from '@/features/cad/documents/features';
import { Evaluator } from '@/features/cad/engine/evaluator';
import { isValidShape, makeFeatureShape, meshTolerances, type Kernel } from '@/features/cad/engine/geometry';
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
