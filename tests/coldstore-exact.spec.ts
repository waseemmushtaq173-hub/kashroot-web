/**
 * The 3D store is the owner's numbers, exactly — nothing rounded, padded or made up. For stores typed in feet and in metres
 * (the owner's own unit), what the scene draws (lib/coldStore storeModel → previewChambers → three/storeScene buildScene, the
 * path the Drawing, the 3D view and the walk all use) is checked against what was typed, to the centimetre:
 *   the building's length, width and height and its main door (wall, distance from the corner, width, height);
 *   every chamber's length × width × height, its door's width and height, and where the owner put it;
 *   every work area the owner sized and placed: exactly there, exactly that size;
 *   a stack: as high as the owner's bins high × one bin's height.
 * Pure: no browser. Run: npx playwright test tests/coldstore-exact.spec.ts
 */
import { expect, test } from '@playwright/test';

import { buildScene, segLength, type StoreScene } from '@/components/rental/three/storeScene';
import { FOOT } from '@/lib/coldLayout';
import { blankChamber, blankStore, previewChambers, storeModel, type StoreDraft } from '@/lib/coldStore';

type Typed = {
  unit: 'ft' | 'm';
  building: { length: number; width: number; height: number; doorFrom: number; doorW: number; doorH: number };
  chambers: { length: number; width: number; height: number; doorW: number; doorH: number; wall?: string; spot?: { x: number; y: number }; binH: number; high: number }[];
  packing?: { l: number; w: number; x: number; y: number };
};

function draft(t: Typed): StoreDraft {
  const d = blankStore(null);
  Object.assign(d, { title: 'Exact test store', ownerName: 'Owner', ownerPhone: '9876543210', managerPhone: '9876543210', district: 'Shopian', area: 'Test', unit: t.unit });
  Object.assign(d.building, {
    length: String(t.building.length),
    width: String(t.building.width),
    height: String(t.building.height),
    door: { wall: 'front', from: String(t.building.doorFrom), width: String(t.building.doorW), height: String(t.building.doorH) },
    sides: 'both',
    ...(t.packing && { spPackingL: String(t.packing.l), spPackingW: String(t.packing.w), spPackingX: String(t.packing.x), spPackingY: String(t.packing.y) }),
  });
  d.chambers = t.chambers.map((o, i) => {
    const c = blankChamber(i + 1, 'bins');
    const m = t.unit === 'ft' ? 1 / FOOT : 1;
    Object.assign(c, {
      count: String(o.high * 5),
      kg: '250',
      floors: '1',
      length: String(o.length),
      width: String(o.width),
      height: String(o.height),
      door: { wall: 'front', from: String(Math.round(1 * m)), width: String(o.doorW), height: String(o.doorH) },
      rate: '45',
      unitL: String(+(1.2 * m).toFixed(2)),
      unitW: String(+(1 * m).toFixed(2)),
      unitH: String(o.binH),
      floorHeights: String(o.height),
      aisle: String(+(2.5 * m).toFixed(2)),
      stackGap: String(+(0.1 * m).toFixed(2)),
      wallGap: String(+(0.3 * m).toFixed(2)),
      stackHigh: String(o.high),
      wallPosition: o.wall ?? '',
      spotX: o.spot ? String(o.spot.x) : '',
      spotY: o.spot ? String(o.spot.y) : '',
    });
    return c;
  });
  return d;
}

function built(d: StoreDraft): StoreScene {
  const model = storeModel(d);
  const errors = model.issues.filter((i) => i.level === 'error').map((i) => i.message);
  expect(errors, 'the typed store has no errors').toEqual([]);
  return buildScene(previewChambers(model, 'test'), model.building);
}

/** The owner's number in metres (the scene works in metres). */
const metres = (n: number, unit: 'ft' | 'm') => (unit === 'ft' ? n * FOOT : n);
const CM = 0.01;

for (const unit of ['ft', 'm'] as const) {
  test(`in ${unit === 'ft' ? 'feet' : 'metres'}: the building, its main door, every chamber, its door, its stack and the placed work area are exactly as typed`, () => {
    const k = unit === 'ft' ? 1 / FOOT : 1;
    const r = (m: number) => Math.round(m * k * 10) / 10; // a number as an owner types it, in their unit
    const t: Typed = {
      unit,
      building: { length: r(60), width: r(42), height: r(12), doorFrom: r(28), doorW: r(4), doorH: r(5) },
      chambers: [
        { length: r(14), width: r(10), height: r(9), doorW: r(3), doorH: r(4), wall: 'LEFT', binH: r(0.76), high: 8 },
        { length: r(16), width: r(11), height: r(9), doorW: r(3.2), doorH: r(4.2), wall: 'RIGHT', binH: r(0.76), high: 8 },
        { length: r(12), width: r(9), height: r(8), doorW: r(2.8), doorH: r(3.8), wall: 'LEFT', binH: r(0.76), high: 7 },
      ],
      packing: { l: r(10), w: r(6), x: r(36), y: r(32) },
    };
    const scene = built(draft(t));
    const m = (n: number) => metres(n, unit);

    // The building: exactly the owner's length, width and height (never grown, as everything fits).
    expect(scene.problems, 'everything fits as typed').toEqual([]);
    expect(scene.building!.length).toBeCloseTo(m(t.building.length), 2);
    expect(scene.building!.width).toBeCloseTo(m(t.building.width), 2);
    expect(scene.building!.height).toBeCloseTo(m(t.building.height), 2);
    expect(Math.abs(scene.hall.w - m(t.building.length)), 'floor as long as the building').toBeLessThan(CM);
    expect(Math.abs(scene.hall.d - m(t.building.width)), 'floor as deep as the building').toBeLessThan(CM);

    // The main door: in the front wall, its distance from the left corner, its width and height.
    const md = scene.mainDoor!;
    expect(md.wall).toBe('front');
    expect(Math.abs(md.from - m(t.building.doorFrom)), 'main door from the corner').toBeLessThan(CM);
    expect(Math.abs(md.width - m(t.building.doorW)), 'main door width').toBeLessThan(CM);
    expect(Math.abs(md.height - m(t.building.doorH)), 'main door height').toBeLessThan(CM);

    // Every chamber: its length × width (either way round, as its door decides how it stands), its height, its door, its wall.
    for (const [i, c] of scene.chambers.entries()) {
      const o = t.chambers[i];
      const want = [m(o.length), m(o.width)].sort((a, b) => a - b);
      const got = [c.rect.w, c.rect.d].sort((a, b) => a - b);
      expect(Math.abs(got[0] - want[0]), `${c.name}: width`).toBeLessThan(CM);
      expect(Math.abs(got[1] - want[1]), `${c.name}: length`).toBeLessThan(CM);
      expect(Math.abs(c.h - m(o.height)), `${c.name}: height`).toBeLessThan(CM);
      expect(Math.abs(segLength(c.door!) - m(o.doorW)), `${c.name}: door width`).toBeLessThan(CM);
      expect(Math.abs(c.doorH - m(o.doorH)), `${c.name}: door height`).toBeLessThan(CM);
      expect(c.side, `${c.name}: on the wall the owner chose`).toBe(o.wall!.toLowerCase());
      // A stack: the owner's bins high × one bin's height.
      const f = c.floors[0];
      expect(Math.abs(f.stackH - o.high * m(o.binH)), `${c.name}: stack height`).toBeLessThan(CM);
    }

    // The packing area: exactly where the owner put it, exactly that size.
    const z = scene.zones.find((x) => x.key === 'packing')!;
    expect(z, 'the packing area is drawn').toBeTruthy();
    expect(Math.abs(z.rect.x - m(t.packing!.x))).toBeLessThan(CM);
    expect(Math.abs(z.rect.y - m(t.packing!.y))).toBeLessThan(CM);
    expect(Math.abs(z.rect.w - m(t.packing!.l))).toBeLessThan(CM);
    expect(Math.abs(z.rect.d - m(t.packing!.w))).toBeLessThan(CM);
    expect(scene.zones.map((x) => x.key), 'no area the owner did not enter').toEqual(['packing']);
  });
}

test('a chamber the owner placed by distance stands exactly there', () => {
  const t: Typed = {
    unit: 'm',
    building: { length: 60, width: 42, height: 12, doorFrom: 28, doorW: 4, doorH: 5 },
    chambers: [{ length: 14, width: 10, height: 9, doorW: 3, doorH: 4, spot: { x: 2, y: 20 }, binH: 0.76, high: 8 }],
  };
  const scene = built(draft(t));
  const c = scene.chambers[0];
  expect(Math.abs(c.rect.x - 2), 'from the left wall').toBeLessThan(CM);
  expect(Math.abs(c.rect.y - 20), 'from the front wall').toBeLessThan(CM);
  expect(Math.abs(c.rect.w - 14) < CM || Math.abs(c.rect.w - 10) < CM, 'its own size').toBe(true);
});
