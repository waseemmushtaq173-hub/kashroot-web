/**
 * KashForge's cold-store chamber without the kernel: its limits and checks,
 * the layout of bins by lib/coldLayout's rules (worked out by hand here),
 * where everything stands in the model, and the figures with their
 * formulas. Pure: no browser.
 * Run: npx playwright test tests/cad-chamber.spec.ts
 */
import { expect, test } from '@playwright/test';

import { CHAMBER_DEFAULTS, chamberBoxes, chamberProblem, coolerBoxes, panelVolumeMm3, STORAGE_EXAMPLES, switchStorage, type ChamberParams } from '@/features/cad/documents/chamber';
import { validateParams, type Feature } from '@/features/cad/documents/features';
import { validateGraph } from '@/features/cad/documents/graph';
import { cartonGrid, chamberFigures, chamberLayout, chamberSize } from '@/features/cad/modules/coldstore/layout';
import { planChamber } from '@/lib/coldLayout';

const chamber = (over: Partial<ChamberParams> = {}): ChamberParams => ({ ...CHAMBER_DEFAULTS, ...over });

test.describe('limits and checks', () => {
  test('the starting values are a valid chamber', () => {
    expect(validateParams('chamber', chamber())).toEqual({ ok: true, params: chamber() });
  });

  test('a value out of range names the field and its range', () => {
    expect(validateParams('chamber', chamber({ binL: 50 }))).toEqual({ ok: false, error: 'Bin length must be between 100 mm and 2,000 mm.' });
    // A carton may be 150 mm long; a bin or crate, its own base, may not.
    expect(validateParams('chamber', chamber({ binL: 150 }))).toEqual({ ok: false, error: 'A bin or crate must be at least 200 mm long and wide.' });
    expect(validateParams('chamber', chamber({ storage: 'cartons', binL: 150 })).ok).toBe(true);
    expect(validateParams('chamber', chamber({ stackHigh: 2.5 }))).toEqual({ ok: false, error: 'Bins in a stack must be a whole number between 0 and 5,000.' });
    expect(validateParams('chamber', { ...chamber(), storage: 'sacks' })).toEqual({ ok: false, error: 'Choose one of the listed options.' });
    expect(validateParams('chamber', chamber({ kgPerBin: 2000 }))).toEqual({ ok: false, error: 'Kg in one bin must be between 0 kg and 1,500 kg.' });
    expect(validateParams('chamber', { ...chamber(), colour: 1 }).ok).toBe(false);
  });

  test('the door must fit the front wall, and the cooling units the back wall', () => {
    expect(chamberProblem(chamber({ doorAt: 6000 }))).toBe('The door does not fit in the front wall: 6,000 mm from the left wall plus 2,400 mm wide is more than the 8,000 mm width.');
    expect(chamberProblem(chamber({ doorHeight: 7000 }))).toBe('The door is higher than the ceiling: 7,000 mm against 6,000 mm.');
    expect(chamberProblem(chamber({ coolers: 3 }))).toBe('3 cooling units 3,000 mm long do not fit along the 8,000 mm back wall.');
    expect(chamberProblem(chamber({ coolers: 0, coolerL: 9000 }))).toBeNull(); // no units, nothing to fit
    expect(validateParams('chamber', chamber({ doorAt: 6000 })).ok).toBe(false);
  });
});

test.describe('the solid', () => {
  test('panels, room and door opening by the chamber’s outer front-left-bottom corner', () => {
    const p = chamber({ x: 1000, y: 2000, z: 0 });
    const { outer, inner, door } = chamberBoxes(p);
    expect(outer).toEqual({ min: [1000, 2000, 0], max: [1000 + 8200, 2000 + 12_200, 6200] });
    expect(inner).toEqual({ min: [1100, 2100, 100], max: [9100, 14_100, 6100] });
    // Through the front wall, 1 mm past both faces, from the inside floor up.
    expect(door).toEqual({ min: [1100 + 2800, 1999, 100], max: [1100 + 5200, 2101, 3100] });
  });

  test('panel volume by formula', () => {
    // 8.2 × 12.2 × 6.2 outside, less 12 × 8 × 6 inside, less the 2.4 × 3 × 0.1 door opening.
    expect(panelVolumeMm3(chamber()) / 1e9).toBeCloseTo(620.248 - 576 - 0.72, 9);
  });
});

test.describe('the layout, by the booking site’s rules', () => {
  test('the starting chamber: 8 rows of 4 stacks, 6 bins high, 192 bins', () => {
    const layout = chamberLayout(chamber());
    // Worked by hand: 5.4 m clear ÷ 0.8 m = 6.75, so 6 high. The walkway runs in from the door's
    // centre (2.5 to 5.5 m), leaving 2.2 m a side: two 1.0 m stacks with a 0.1 m gap. Rows:
    // 12 − 1 (inside the door) − 0.3 (back gap) = 10.7 m, at 1.2 m + 0.1 m a row: 8.
    expect(layout.problems).toEqual([]);
    expect({ rows: layout.plan.rows, cols: layout.plan.cols, aisleAfter: layout.plan.aisleAfter }).toEqual({ rows: 8, cols: 4, aisleAfter: 2 });
    expect(layout.binsPerStack).toBe(6);
    expect(layout.bins).toBe(192);
    // The bins are turned to stand 1.0 m across and 1.2 m deep: that fits more.
    expect(layout.bin).toEqual([1000, 1200, 800]);
    // The first stack: 0.4 m from the inner left wall, 1 m in from the door, on the inside floor.
    expect(layout.stacks[0]).toEqual([100 + 400, 100 + 1000, 100]);
    expect(layout.aisle).toEqual({ min: [100 + 2500, 100, 100], max: [100 + 5500, 12_100, 100] });
    expect(layout.notes).toEqual([]);
  });

  test('is exactly coldLayout’s plan, moved into the model', () => {
    const p = chamber({ x: -3000, y: 500, z: 250, length: 20_000, width: 14_000, doorAt: 5000 });
    const plan = planChamber(chamberSize(p));
    const layout = chamberLayout(p);
    expect(layout.stacks).toHaveLength(plan.rows * plan.cols);
    expect(layout.stacks[0]).toEqual([-3000 + 100 + plan.colX[0] * 1000, 500 + 100 + plan.rowZ[0] * 1000, 250 + 100]);
    expect(layout.bins).toBe(plan.rows * plan.cols * plan.boxesPerPlace);
  });

  test('a set stack height is kept when it fits, and refused when it does not', () => {
    expect(chamberLayout(chamber({ stackHigh: 4 })).bins).toBe(32 * 4);
    expect(chamberLayout(chamber({ stackHigh: 9 })).problems[0]).toMatch(/^Only 6 boxes fit on one place/);
  });

  test('says when it is too small, when the coolers sit over the stacks, and when a bin will not pass the door', () => {
    expect(chamberLayout(chamber({ length: 2000, width: 2000, doorAt: 0, doorWidth: 1200, coolers: 0 })).problems).toEqual(['The chamber is too small for one stack with these gaps and walkway.']);
    // No air gap under the ceiling: 7 bins high, 5.6 m, against units hanging from 5.4 m (6 m − 0.6 m).
    const clash = chamberLayout(chamber({ topGap: 0 }));
    expect(clash.binsPerStack).toBe(7);
    expect(clash.notes).toContain('The back stacks stand 200 mm higher than the underside of the cooling units they reach under. Stack lower, or move the stacks off the back wall (a larger air gap there).');
    expect(chamberLayout(chamber({ doorWidth: 900 })).notes).toContain('A bin is 1,000 mm across at its narrowest, but the door is only 900 mm wide.');
  });

  test('cooling units hang under the ceiling at the back wall, spread evenly', () => {
    expect(coolerBoxes(chamber())).toEqual([
      { min: [100 + 500, 12_100 - 800, 6100 - 600], max: [100 + 3500, 12_100, 6100] },
      { min: [100 + 4500, 12_100 - 800, 6100 - 600], max: [100 + 7500, 12_100, 6100] },
    ]);
  });
});

test.describe('figures', () => {
  const byLabel = (p: ChamberParams, panel?: number) => Object.fromEntries(chamberFigures(p, chamberLayout(p), panel).map((f) => [f.label, f]));

  test('each comes with how it is worked out', () => {
    const f = byLabel(chamber());
    expect(f['Floor area inside']).toEqual({ label: 'Floor area inside', value: '96 m²', formula: '12 m × 8 m' });
    expect(f['Volume inside']).toMatchObject({ value: '576 m³', formula: '12 m × 8 m × 6 m' });
    expect(f.Stacks).toMatchObject({ value: '32', formula: '8 rows from the door × 4 stacks (2 left of the walkway and 2 right)' });
    expect(f['Bins in a stack']).toMatchObject({ value: '6 bins high' });
    expect(f.Bins).toMatchObject({ value: '192', formula: '32 stacks × 6' });
    // 192 × 0.96 m³ = 184.32 m³ of 576 m³.
    expect(f['Room the bins take']).toMatchObject({ value: '32%' });
    expect(f.Panels.value).toBe('43.528 m³');
  });

  test('tonnes only from the kg the designer enters', () => {
    expect(byLabel(chamber())['Weight stored']).toMatchObject({ value: '—', formula: 'Enter the kg in one bin to see tonnes.' });
    expect(byLabel(chamber({ kgPerBin: 350 }))['Weight stored']).toMatchObject({ value: '67.2 t', formula: '192 bins × 350 kg' });
  });

  test('the panel volume says when OpenCASCADE measured it', () => {
    expect(byLabel(chamber()).Panels.formula).not.toMatch(/OpenCASCADE/);
    expect(byLabel(chamber(), 43_528_000_000).Panels.formula).toMatch(/Measured by OpenCASCADE\.$/);
  });
});

test('operations never take a chamber', () => {
  const room: Feature = { id: 'c', name: 'Chamber 1', visible: true, type: 'chamber', params: chamber() };
  const box: Feature = { id: 'b', name: 'Box 1', visible: true, type: 'box', params: { length: 1, width: 1, height: 1, x: 0, y: 0, z: 0 } };
  const cut: Feature = { id: 'k', name: 'Cut 1', visible: true, type: 'boolean', params: { op: 'cut', target: 'c', tools: ['b'] } };
  expect(validateGraph([room, box, cut])).toEqual({ ok: false, error: 'Cut 1 cannot take Chamber 1: a chamber or cold store is changed only in its own panel.' });
});

test.describe('cartons on racked places', () => {
  const cartons = (over: Partial<ChamberParams> = {}) => chamber({ storage: 'cartons', ...STORAGE_EXAMPLES.cartons, ...over });

  test('switching what is stored brings that kind’s example sizes; the room stays', () => {
    const p = switchStorage(chamber({ length: 14_000 }), 'cartons');
    expect(p).toMatchObject({ storage: 'cartons', binL: 500, binW: 300, binH: 300, placeL: 1200, placeW: 1000, base: 150, length: 14_000 });
    expect(switchStorage(p, 'cartons')).toBe(p);
    expect(switchStorage(p, 'bins')).toMatchObject({ storage: 'bins', binL: 1200, binW: 1000, binH: 800 });
  });

  test('cartons lie turned when that fits more, as coldLayout counts them', () => {
    // 500 × 300 cartons on a 1,200 × 1,000 place: 2 × 3 = 6 as they come, 4 × 2 = 8 turned.
    expect(cartonGrid({ l: 1200, w: 1000 }, { l: 500, w: 300 })).toEqual({ alongL: 4, alongW: 2, sizeL: 300, sizeW: 500 });
    // When both ways fit as many, they stay as they come.
    expect(cartonGrid({ l: 1000, w: 1000 }, { l: 500, w: 250 })).toEqual({ alongL: 2, alongW: 4, sizeL: 500, sizeW: 250 });
  });

  test('the example: 32 places of 8 a layer × 17 layers, 4,352 cartons', () => {
    const layout = chamberLayout(cartons());
    // 6 m − 0.6 m air gap − 0.15 m base = 5.25 m, ÷ 0.3 m = 17.5: 17 layers. The places stand as the bins did.
    expect(layout.problems).toEqual([]);
    expect({ rows: layout.plan.rows, cols: layout.plan.cols, perLayer: layout.plan.perLayer, layers: layout.layers }).toEqual({ rows: 8, cols: 4, perLayer: 8, layers: 17 });
    expect(layout.bins).toBe(32 * 136);
    expect(layout.racked).toBe(true);
    // The place stands 1.0 m across and 1.2 m deep, so the cartons lie 2 across (500 mm) and 4 deep (300 mm).
    expect(layout.place).toEqual([1000, 1200]);
    expect(layout.grid).toEqual([2, 4]);
    expect(layout.bin).toEqual([500, 300, 300]);
    expect(layout.gridOffset).toEqual([0, 0]);
    expect(layout.stackTop).toBe(100 + 150 + 17 * 300);
  });

  test('figures say cartons and places, and a set count leaves a part-full top layer', () => {
    const f = Object.fromEntries(chamberFigures(cartons({ kgPerBin: 20 }), chamberLayout(cartons({ kgPerBin: 20 }))).map((x) => [x.label, x]));
    expect(f.Places).toMatchObject({ value: '32', formula: '8 rows from the door × 4 places (2 left of the walkway and 2 right)' });
    expect(f['Cartons on a place']).toMatchObject({ value: '8 a layer × 17 layers' });
    expect(f.Cartons).toMatchObject({ value: '4,352', formula: '32 places × 136' });
    expect(f['Weight stored']).toMatchObject({ value: '87 t', formula: '4,352 cartons × 20 kg' });
    const counted = chamberLayout(cartons({ stackHigh: 100 }));
    expect(counted.layers).toBe(13);
    expect(chamberFigures(cartons({ stackHigh: 100 }), counted).find((x) => x.label === 'Cartons on a place')?.value).toBe('8 a layer, 13 layers (4 on top)');
  });
});
