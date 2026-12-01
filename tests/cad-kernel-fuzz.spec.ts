/**
 * Random models on the real OpenCASCADE build: whatever a person makes,
 * building, measuring and exporting never throw, and every result is a
 * measured shape or a failure in words. Seeded. Pure: no browser.
 * Run: npx playwright test tests/cad-kernel-fuzz.spec.ts
 */
import { expect, test } from '@playwright/test';

import { bodyIds } from '@/features/cad/documents/graph';
import { Evaluator } from '@/features/cad/engine/evaluator';
import type { Kernel } from '@/features/cad/engine/geometry';
import { randomModel, seeded } from './cad-fuzz-helpers';

let kernel: Kernel;

test.beforeAll(async () => {
  const opencascade = (await import('replicad-opencascadejs')).default;
  const replicad = await import('replicad');
  const oc = await opencascade();
  replicad.setOC(oc);
  kernel = { replicad, oc };
});

test('40 random models: every feature built and measured, or refused with a reason; never a throw', async () => {
  test.setTimeout(240_000);
  const r = seeded(4242);
  const tally = { ok: 0, failed: 0, measured: 0, exported: 0 };
  const reasons = new Map<string, number>();
  for (let i = 0; i < 40; i++) {
    const features = randomModel(r, 4 + r.int(8));
    const evaluator = new Evaluator(kernel);
    const { results } = evaluator.build(features);
    expect(results.map((x) => x.id).sort()).toEqual(features.map((f) => f.id).sort());
    for (const result of results) {
      if (result.state === 'ok') {
        tally.ok++;
        expect(Number.isFinite(result.volumeMm3) && result.volumeMm3 >= 0, JSON.stringify(features)).toBe(true);
        expect([...result.bounds.min, ...result.bounds.max].every(Number.isFinite)).toBe(true);
        expect(result.mesh.indices.length % 3).toBe(0);
      } else {
        tally.failed++;
        reasons.set(`${result.code}: ${result.message.slice(0, 70)}`, (reasons.get(`${result.code}: ${result.message.slice(0, 70)}`) ?? 0) + 1);
        expect(result.message.length, `${result.code} for ${JSON.stringify(features.find((f) => f.id === result.id))}`).toBeGreaterThan(10);
      }
    }
    const built = bodyIds(features).filter((id) => results.find((x) => x.id === id)?.state === 'ok');
    if (built.length >= 2) {
      const m = evaluator.measure(built[0], built[built.length - 1]);
      expect(m.ok ? Number.isFinite(m.distanceMm) : m.message.length > 0).toBe(true);
      tally.measured++;
    }
    if (built.length) {
      const file = await evaluator.exportStep(built.map((id) => ({ id, name: id })));
      expect(file.ok ? new TextDecoder().decode(file.bytes.slice(0, 13)) : file.message).toBe(file.ok ? 'ISO-10303-21;' : (file as { message: string }).message);
      tally.exported++;
    }
    evaluator.dispose();
  }
  // Both outcomes happen: the models are not all easy, nor all broken.
  expect(tally.ok).toBeGreaterThan(100);
  expect(tally.failed).toBeGreaterThan(0);
  expect(tally.exported).toBeGreaterThan(30);
  console.log('kernel fuzz:', JSON.stringify(tally));
  for (const [reason, n] of [...reasons].sort((a, b) => b[1] - a[1])) console.log(`  ${n} × ${reason}`);
});
