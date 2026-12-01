/**
 * KashForge's budgets on the real OpenCASCADE build, at the model limit:
 * how long 500 features take to build, that an edit rebuilds only what
 * depends on it, that memory stops growing however often a model is
 * edited or rebuilt, and how long the largest cold store takes to lay out.
 * The budgets are generous for slow CI machines; the measured numbers are
 * printed. Pure: no browser.
 * Run: npx playwright test tests/cad-performance.spec.ts
 */
import { expect, test } from '@playwright/test';

import { CHAMBER_DEFAULTS, STORAGE_EXAMPLES } from '@/features/cad/documents/chamber';
import { MAX_FEATURES, type Feature } from '@/features/cad/documents/features';
import { validateGraph } from '@/features/cad/documents/graph';
import { arrangeChambers, STORE_DEFAULTS, storeChamber, type StoreParams } from '@/features/cad/documents/store';
import { Evaluator } from '@/features/cad/engine/evaluator';
import type { Kernel } from '@/features/cad/engine/geometry';
import { chamberLayout, MAX_DRAWN_BINS } from '@/features/cad/modules/coldstore/layout';

let kernel: Kernel;
/** The WebAssembly heap, in bytes: it grows when OpenCASCADE needs more, and never shrinks. */
const heap = () => (kernel.oc as unknown as { wasmMemory: WebAssembly.Memory }).wasmMemory.buffer.byteLength;
const MB = 1024 * 1024;

test.beforeAll(async () => {
  const opencascade = (await import('replicad-opencascadejs')).default;
  const replicad = await import('replicad');
  const oc = await opencascade();
  replicad.setOC(oc);
  kernel = { replicad, oc };
});

const f = (id: string, type: Feature['type'], params: Record<string, unknown>): Feature => ({ id, name: id, visible: true, type, params } as Feature);

/** 500 features, the most a model holds: boxes, cylinders, fillets, chamfers, moves, sketches and extrusions. */
function biggestModel(): Feature[] {
  const out: Feature[] = [];
  for (let i = 0; i < 150; i++) out.push(f(`b${i}`, 'box', { length: 1000 + (i % 7) * 100, width: 800, height: 600, x: (i % 15) * 2000, y: Math.floor(i / 15) * 2000, z: 0 }));
  for (let i = 0; i < 100; i++) out.push(f(`c${i}`, 'cylinder', { radius: 300, height: 900, x: (i % 10) * 2000 + 500, y: 25_000 + Math.floor(i / 10) * 2000, z: 0 }));
  for (let i = 0; i < 100; i++) out.push(f(`fl${i}`, 'fillet', { target: `b${i}`, radius: 50, edges: 'vertical' }));
  for (let i = 100; i < 150; i++) out.push(f(`ch${i}`, 'chamfer', { target: `b${i}`, distance: 30, edges: 'top' }));
  for (let i = 0; i < 50; i++) out.push(f(`mv${i}`, 'transform', { target: `c${i}`, dx: 0, dy: 0, dz: 100, rotateZ: 15 }));
  for (let i = 0; i < 25; i++) {
    out.push(f(`s${i}`, 'sketch', { plane: 'XY', offset: 0, profile: 'circle', u: i * 2000, v: 50_000, radius: 400 }));
    out.push(f(`e${i}`, 'extrude', { target: `s${i}`, distance: 500, direction: 'normal' }));
  }
  return out;
}

test('500 features: built within budget; an edit rebuilds only what depends on it', () => {
  test.setTimeout(240_000);
  const model = biggestModel();
  expect(model).toHaveLength(MAX_FEATURES);
  let t = performance.now();
  expect(validateGraph(model)).toEqual({ ok: true });
  const graphMs = performance.now() - t;

  const evaluator = new Evaluator(kernel);
  t = performance.now();
  const first = evaluator.build(model);
  const fullMs = performance.now() - t;
  expect(first.results.filter((r) => r.state !== 'ok')).toEqual([]);

  // Box 7 is filleted: changing it rebuilds the box and its fillet, nothing else.
  const edited = model.map((x) => (x.id === 'b7' ? ({ ...x, params: { ...x.params, length: 1550 } } as Feature) : x));
  t = performance.now();
  const second = evaluator.build(edited);
  const editMs = performance.now() - t;
  expect(second.results.map((r) => r.id)).toEqual(['b7', 'fl7']);
  expect(second.unchanged).toHaveLength(MAX_FEATURES - 2);
  evaluator.dispose();

  console.log(`500 features: graph check ${graphMs.toFixed(1)} ms, full build ${(fullMs / 1000).toFixed(2)} s, one edit ${editMs.toFixed(0)} ms`);
  expect(graphMs).toBeLessThan(200);
  expect(fullMs).toBeLessThan(90_000);
  expect(editMs).toBeLessThan(3000);
});

test('memory stops growing: 30 edits, and a model built and cleared again and again', () => {
  test.setTimeout(240_000);
  const model = biggestModel().slice(0, 200);
  const evaluator = new Evaluator(kernel);
  evaluator.build(model);
  // Warm up: OpenCASCADE's allocator settles after the first rounds.
  for (let i = 0; i < 5; i++) evaluator.build(model.map((x) => (x.id === 'b3' ? ({ ...x, params: { ...x.params, height: 600 + i } } as Feature) : x)));
  const afterWarmUp = heap();
  for (let i = 0; i < 30; i++) evaluator.build(model.map((x) => (x.id === 'b3' ? ({ ...x, params: { ...x.params, height: 700 + i } } as Feature) : x)));
  const afterEdits = heap();
  expect(evaluator.size).toBe(model.length);

  // Built and cleared: every shape is freed on clearing, so the heap holds steady.
  evaluator.build([]);
  expect(evaluator.size).toBe(0);
  evaluator.build(model);
  evaluator.build([]);
  const afterFirstCycle = heap();
  for (let i = 0; i < 5; i++) {
    evaluator.build(model);
    evaluator.build([]);
  }
  const afterCycles = heap();
  evaluator.dispose();

  console.log(`heap: ${(afterWarmUp / MB).toFixed(0)} MB after warm-up, ${(afterEdits / MB).toFixed(0)} MB after 30 edits, ${(afterFirstCycle / MB).toFixed(0)} → ${(afterCycles / MB).toFixed(0)} MB over 5 build-and-clear cycles`);
  expect(afterEdits - afterWarmUp).toBeLessThan(64 * MB);
  expect(afterCycles - afterFirstCycle).toBeLessThan(32 * MB);
});

test('the largest cold store lays out within budget', () => {
  // Twelve chambers of racked cartons along both sides of the passage, in a building big enough for them.
  const p: StoreParams = { ...STORE_DEFAULTS, ...STORAGE_EXAMPLES.cartons, storage: 'cartons', count: 12, bWidth: 60_000 };
  let t = performance.now();
  const arrangement = arrangeChambers(p);
  const layout = chamberLayout(storeChamber(p));
  const ms = performance.now() - t;
  expect(arrangement.problems).toEqual([]);
  const cartons = 12 * layout.bins;
  console.log(`12-chamber store: laid out in ${ms.toFixed(1)} ms; ${cartons.toLocaleString('en-IN')} cartons`);
  expect(ms).toBeLessThan(500);
  // Each chamber alone is under the limit, the store is not: the view draws it as whole stacks (StoreContents).
  expect(layout.bins).toBeLessThan(MAX_DRAWN_BINS);
  expect(cartons).toBeGreaterThan(MAX_DRAWN_BINS);

  // One very long chamber: past 20,000 bins the view draws whole stacks.
  t = performance.now();
  const big = chamberLayout({ ...CHAMBER_DEFAULTS, ...STORAGE_EXAMPLES.cartons, storage: 'cartons', length: 70_000, width: 30_000, doorAt: 13_800 });
  expect(performance.now() - t).toBeLessThan(500);
  expect(big.drawStacks).toBe(true);
});
