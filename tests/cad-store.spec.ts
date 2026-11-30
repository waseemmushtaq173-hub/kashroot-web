/**
 * KashForge's cold store without the kernel: where lib/coldStore's
 * arrangement stands each chamber (worked out by hand here), how each is
 * turned to face the passage, what does not fit, and the figures. Pure: no
 * browser.
 * Run: npx playwright test tests/cad-store.spec.ts
 */
import { expect, test } from '@playwright/test';

import { panelVolumeMm3 } from '@/features/cad/documents/chamber';
import { validateParams } from '@/features/cad/documents/features';
import { arrangeChambers, buildingVolumeMm3, STORE_DEFAULTS, storeBoxes, storeChamber, storeProblem, storeVolumeMm3, turnPoint, type StoreParams } from '@/features/cad/documents/store';
import { storeFigures } from '@/features/cad/modules/coldstore/layout';

const store = (over: Partial<StoreParams> = {}): StoreParams => ({ ...STORE_DEFAULTS, ...over });

test('the starting values are a valid store', () => {
  expect(validateParams('store', store())).toEqual({ ok: true, params: store() });
  expect(validateParams('store', store({ count: 13 }))).toEqual({ ok: false, error: 'How many chambers must be a whole number between 1 and 12.' });
  expect(validateParams('store', { ...store(), sides: 'middle' })).toEqual({ ok: false, error: 'Choose one of the listed options.' });
});

test('the building checks: main door in the front wall, chambers under the roof, and the chamber’s own checks', () => {
  expect(storeProblem(store({ mainAt: 26_000 }))).toBe('The main door does not fit in the front wall: 26,000 mm from the left wall plus 3,600 mm wide is more than the 28,000 mm length.');
  expect(storeProblem(store({ mainHeight: 9000 }))).toBe('The main door is higher than the roof: 9,000 mm against 8,000 mm.');
  expect(storeProblem(store({ height: 7900 }))).toBe('A chamber stands 8,100 mm high with its panels, more than the 8,000 mm inside the building.');
  expect(storeProblem(store({ doorAt: 6000 }))).toMatch(/^The door does not fit in the front wall/);
});

test('a chamber turned to face its side of the passage', () => {
  // Door wall along local −Y: turned +90° it faces +X (a chamber on the left of the passage), −90° faces −X.
  expect(turnPoint(90, 1, 0)).toEqual([-0, 1]);
  expect(turnPoint(-90, 1, 0)).toEqual([0, -1]);
  expect(turnPoint(180, 1, 2)).toEqual([-1, -2]);
});

test('four chambers, two each side of the passage, by the booking site’s rules', () => {
  // The passage is centred on the main door: 12.2 to 15.8 m across a 28 m building, leaving 12.2 m each side.
  // A chamber is 12.2 m deep with its panels and 8.2 m wide: 1 left, 2 right, 3 left behind 1, 4 right behind 2.
  const a = arrangeChambers(store());
  expect(a.problems).toEqual([]);
  expect(a.notes).toEqual([]);
  const inner = 150; // the building's wall
  expect(a.placements.map((p) => [p.side, p.turn, p.fits, p.footprint])).toEqual([
    ['left', 90, true, { min: [inner, inner], max: [inner + 12_200, inner + 8200] }],
    ['right', -90, true, { min: [inner + 15_800, inner], max: [inner + 28_000, inner + 8200] }],
    ['left', 90, true, { min: [inner, inner + 8200], max: [inner + 12_200, inner + 16_400] }],
    ['right', -90, true, { min: [inner + 15_800, inner + 8200], max: [inner + 28_000, inner + 16_400] }],
  ]);
  // Chamber 1's door wall (its own y = 0) lands on the passage side of its footprint.
  const [c1] = a.placements;
  const doorCorner = turnPoint(c1.turn, 0, 0);
  expect(doorCorner[0] + c1.offset[0]).toBe(inner + 12_200);
  expect(a.passage).toEqual({ min: [inner + 12_200, inner], max: [inner + 15_800, inner + 18_000] });
});

test('chambers on one side, an L-bank, and chambers that do not fit', () => {
  const left = arrangeChambers(store({ count: 2, sides: 'left' }));
  expect(left.placements.map((p) => p.side)).toEqual(['left', 'left']);
  expect(left.problems).toEqual([]);

  // Four down the left (lib/coldStore's L_BANK_LEFT), the fifth along the far wall with its door towards the main door.
  const l = arrangeChambers(store({ count: 5, sides: 'lbank', bWidth: 40_000 }));
  expect(l.placements.map((p) => [p.side, p.turn])).toEqual([
    ['left', 90],
    ['left', 90],
    ['left', 90],
    ['left', 90],
    ['back', 0],
  ]);

  // Six chambers need three deep each side: 24.6 m, but the building is 18 m deep.
  const six = arrangeChambers(store({ count: 6 }));
  expect(six.placements.map((p) => p.fits)).toEqual([true, true, true, true, false, false]);
  expect(six.problems).toHaveLength(2);
  expect(six.problems[0]).toMatch(/^Chamber 5 does not fit on the left of the passage/);
});

test('the store’s figures', () => {
  const p = store({ kgPerBin: 350 });
  const f = Object.fromEntries(storeFigures(p, arrangeChambers(p)).map((x) => [x.label, x]));
  expect(f['Building floor inside']).toMatchObject({ value: '504 m²', formula: '28 m × 18 m' });
  expect(f.Chambers).toMatchObject({ value: '4', formula: 'On both sides of the passage' });
  expect(f['Chamber floor inside']).toMatchObject({ value: '384 m²', formula: '4 × 12 m × 8 m, 76.2% of the building' });
  // Each chamber is the example chamber: 192 bins.
  expect(f.Bins).toMatchObject({ value: '768', formula: '4 chambers × 192 (32 stacks × 6)' });
  expect(f['Weight stored']).toMatchObject({ value: '268.8 t' });
  // 28.3 × 18.3 × 8.15 − 28 × 18 × 8 − 3.6 × 4.5 × 0.15 = 186.3735 m³, plus 4 × 43.528 m³.
  expect(buildingVolumeMm3(p) / 1e9).toBeCloseTo(186.3735, 9);
  expect(storeVolumeMm3(p)).toBeCloseTo(buildingVolumeMm3(p) + 4 * panelVolumeMm3(storeChamber(p)), 3);

  const six = store({ count: 6 });
  const g = Object.fromEntries(storeFigures(six, arrangeChambers(six)).map((x) => [x.label, x]));
  expect(g.Chambers).toMatchObject({ value: '4 of 6', formula: 'On both sides of the passage; 2 do not fit' });
  expect(g.Bins.value).toBe('768'); // only the chambers that stand count
});

test('the building: walls and roof open to the ground, the main door from the ground up', () => {
  const { outer, inner, door } = storeBoxes(store({ x: 1000 }));
  expect(outer).toEqual({ min: [1000, 0, 0], max: [1000 + 28_300, 18_300, 8150] });
  expect(inner).toEqual({ min: [1150, 150, 0], max: [1150 + 28_000, 18_150, 8000] });
  expect(door).toEqual({ min: [1150 + 12_200, -1, -1], max: [1150 + 15_800, 151, 4500] });
});
