/**
 * The places of a store as cells: every place of every floor of every chamber, with what it is for the months looked at
 * (free, part-full, held, booked, mine, blocked) and how many bins or crates still fit on it. Shared by both 3D views
 * (ColdStore3D and the React Three Fiber ColdStoreFiber), so they draw exactly the same places.
 */
import type { Look } from '@/components/rental/placeLook';
import type { Cell } from '@/components/rental/three/buildStore';
import type { StoreScene } from '@/components/rental/three/storeScene';
import type { ColdChamber } from '@/lib/db/coldMap';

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
