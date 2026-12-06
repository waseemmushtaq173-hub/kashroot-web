/**
 * The places of a store as cells: every place of every floor of every chamber, with what it is for the months looked at
 * (free, part-full, held, booked, mine, blocked) and how many bins or crates still fit on it; and a place in words. Shared by
 * both 3D views (ColdStore3D and the React Three Fiber ColdStoreFiber), so they draw and name exactly the same places.
 */
import { PLACE_LOOK, type Look } from '@/components/rental/placeLook';
import type { Cell } from '@/components/rental/three/buildStore';
import type { SceneChamber, StoreScene } from '@/components/rental/three/storeScene';
import { countText, unitWord } from '@/lib/coldStore';
import { placeLabel, type ColdChamber } from '@/lib/db/coldMap';

/** The places of the store as cells, with what each is for the months looked at. */
export function cellsOf(scene: StoreScene, stateOf: (c: ColdChamber, slot: string) => Look, roomOf: (c: ColdChamber, slot: string) => number): Cell[] {
  const out: Cell[] = [];
  for (const c of scene.chambers) {
    c.floors.forEach((f, fi) => {
      f.places.forEach((p, pi) => {
        const look: Look = p.blocked ? 'blocked' : stateOf(f.row, p.slot);
        const free = look === 'blocked' ? 0 : Math.max(0, roomOf(f.row, p.slot));
        out.push({ chamber: c.index, floor: fi, place: pi, row: p.row, col: p.col, slot: p.slot, look, free, full: 1 - free / Math.max(1, f.k) });
      });
    });
  }
  return out;
}

/** A place in words: "Chamber 2 · Floor 1 · Row 3, stack 4 · 4 bins free". */
export function placeText(c: SceneChamber, cell: Cell): string {
  const f = c.floors[cell.floor];
  const st = c.storage;
  const at = `${f.row.name} · ${placeLabel(cell.slot)}`;
  switch (cell.look) {
    case 'free':
      return `${at} · ${countText(cell.free, st)} free`;
    case 'part':
      return `${at} · shared, room for ${cell.free.toLocaleString('en-IN')} of ${countText(f.k, st)}`;
    case 'selected':
      return `${at} · your choice (${countText(cell.free, st)})`;
    case 'held':
      return `${at} · ${PLACE_LOOK.held.label}`;
    case 'booked':
      return `${at} · ${PLACE_LOOK.booked.label}`;
    case 'mine':
      return `${at} · your ${unitWord(st)}`;
    default:
      return `${at} · no place here`;
  }
}
