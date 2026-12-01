/**
 * Bad input, by the thousand: random valid projects made through the
 * workspace's own rules, then broken in every way a file can be (keys
 * missing, values of the wrong kind or size, duplicate ids, references to
 * nothing or to later features, cut-off files, other versions). Opening one
 * must never throw: it is refused with a reason, or what it opens obeys
 * every rule. Chamber and store layouts get random settings the same way.
 * Seeded, so a failure can be run again. Pure: no browser.
 * Run: npx playwright test tests/cad-fuzz.spec.ts
 */
import { expect, test } from '@playwright/test';

import { CHAMBER_DEFAULTS, CHAMBER_FIELDS, STORAGES, type ChamberParams } from '@/features/cad/documents/chamber';
import { parseDocument, serializeDocument } from '@/features/cad/documents/document';
import { FeatureSchema, validateParams } from '@/features/cad/documents/features';
import { validateGraph } from '@/features/cad/documents/graph';
import { arrangeChambers, STORE_DEFAULTS, STORE_FIELDS, STORE_SIDES, type StoreParams } from '@/features/cad/documents/store';
import { chamberFigures, chamberLayout, storeFigures } from '@/features/cad/modules/coldstore/layout';
import { randomModel, seeded, type Rand } from './cad-fuzz-helpers';

const JUNK: unknown[] = [null, -1, 0, 1e308, -1e308, 1.5, '', 'x', '<script>alert(1)</script>', 'NaN', [], [[[[]]]], {}, { format: 'kashforge' }, true, '1e400'];

/** Every path into a JSON value, for picking where to break it. */
function paths(v: unknown, at: (string | number)[] = [], out: (string | number)[][] = []): (string | number)[][] {
  out.push(at);
  if (Array.isArray(v)) v.forEach((x, i) => paths(x, [...at, i], out));
  else if (v && typeof v === 'object') for (const k of Object.keys(v)) paths((v as Record<string, unknown>)[k], [...at, k], out);
  return out;
}

function breakOne(r: Rand, doc: Record<string, unknown>): string {
  const copy = JSON.parse(JSON.stringify(doc)) as Record<string, unknown>;
  const roll = r.next();
  const features = copy.features as Record<string, unknown>[];
  if (roll < 0.08) return JSON.stringify(copy).slice(0, r.int(JSON.stringify(copy).length));
  if (roll < 0.14) copy.schemaVersion = r.pick([0, 2, -1, '1', null, 1.5]);
  else if (roll < 0.2 && features.length) features.push(JSON.parse(JSON.stringify(r.pick(features))));
  else if (roll < 0.28 && features.length) {
    const f = r.pick(features) as { params: Record<string, unknown> };
    const ids = features.map((x) => x.id as string);
    f.params.target = r.pick([...ids, 'missing', '', 42]);
  } else if (roll < 0.33 && features.length > 1) features.reverse();
  else {
    const all = paths(copy).filter((p) => p.length > 0);
    const path = r.pick(all);
    let parent: Record<string | number, unknown> = copy;
    for (const k of path.slice(0, -1)) parent = parent[k] as Record<string | number, unknown>;
    const last = path[path.length - 1];
    if (r.next() < 0.35 && !Array.isArray(parent)) delete parent[last];
    else parent[last] = r.pick(JUNK);
  }
  return JSON.stringify(copy);
}

test('3,000 broken project files: never a crash; refused with a reason, or opened obeying every rule', () => {
  const r = seeded(20261201);
  let refused = 0;
  let opened = 0;
  for (let round = 0; round < 60; round++) {
    const features = randomModel(r, 2 + r.int(10));
    const doc = JSON.parse(serializeDocument({ format: 'kashforge', schemaVersion: 1, name: 'Fuzz', units: 'mm', upAxis: 'Z', createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(), features }));
    for (let k = 0; k < 50; k++) {
      const text = breakOne(r, doc);
      const result = parseDocument(text);
      if (!result.ok) {
        refused++;
        expect(result.error.length, text.slice(0, 200)).toBeGreaterThan(10);
        continue;
      }
      opened++;
      expect(validateGraph(result.doc.features), text.slice(0, 200)).toEqual({ ok: true });
      for (const f of result.doc.features) {
        expect(FeatureSchema.safeParse(f).success).toBe(true);
        expect(validateParams(f.type, f.params as Record<string, unknown>).ok, `${f.type} ${JSON.stringify(f.params)}`).toBe(true);
      }
    }
  }
  // Both kinds happened: the breaks are real, and some are harmless (a name changed, a feature hidden).
  expect(refused).toBeGreaterThan(1000);
  expect(opened).toBeGreaterThan(50);
});

test('the random models themselves are valid projects', () => {
  const r = seeded(7);
  for (let i = 0; i < 40; i++) {
    const features = randomModel(r, 12);
    expect(validateGraph(features)).toEqual({ ok: true });
  }
});

test('chamber and store layouts with random settings: never a crash, never a non-number', () => {
  const r = seeded(1201);
  const finite = (xs: number[]) => xs.every(Number.isFinite);
  const value = (min: number, max: number) => {
    const roll = r.next();
    return roll < 0.15 ? min : roll < 0.3 ? max : Math.round((min + (max - min) * r.next() ** 3) * 10) / 10;
  };
  for (let i = 0; i < 400; i++) {
    const c: ChamberParams = { ...CHAMBER_DEFAULTS, storage: r.pick(STORAGES) };
    for (const f of CHAMBER_FIELDS) if (r.next() < 0.4) c[f.key] = f.kind === 'count' ? Math.round(value(f.min, f.max)) : value(f.min, f.max);
    const layout = chamberLayout(c);
    expect(finite(layout.stacks.flat()), JSON.stringify(c)).toBe(true);
    expect(Number.isInteger(layout.bins) && layout.bins >= 0).toBe(true);
    for (const fig of chamberFigures(c, layout)) expect(fig.value, `${fig.label} ${JSON.stringify(c)}`).not.toMatch(/NaN|Infinity|undefined/);

    const s: StoreParams = { ...STORE_DEFAULTS, sides: r.pick(STORE_SIDES), storage: r.pick(STORAGES) };
    for (const f of [...STORE_FIELDS, ...CHAMBER_FIELDS]) if (r.next() < 0.3) (s as Record<string, number | string>)[f.key] = f.kind === 'count' ? Math.round(value(f.min, f.max)) : value(f.min, f.max);
    const arrangement = arrangeChambers(s);
    expect(arrangement.placements).toHaveLength(s.count);
    expect(finite(arrangement.placements.flatMap((p) => [...p.offset, ...p.footprint.min, ...p.footprint.max]))).toBe(true);
    for (const fig of storeFigures(s, arrangement)) expect(fig.value, `${fig.label} ${JSON.stringify(s)}`).not.toMatch(/NaN|Infinity|undefined/);
  }
});
