/**
 * The cold-store feature: a building with insulated walls, a roof and a
 * main door in its front wall, and identical chambers standing along the
 * passage from the main door. Each chamber is a documents/chamber.ts
 * chamber, turned so its door opens onto the passage.
 *
 * Where the chambers stand is lib/coldStore's arrangeStore, the rules the
 * owner wizard and the booking site use: 1 on the left, 2 on the right and
 * so on for both sides (or all on one side, or an L-bank of four on the
 * left and the rest along the far wall), each against the last, from the
 * main door inward, with the floor in front of every chamber door kept
 * clear. arrangeStore's own messages name the wizard's screens, so
 * KashForge words its own from where each chamber ended up.
 *
 * Pure: shared by the geometry worker and the page. Lengths in mm here,
 * metres in lib/coldStore; converted only in this file.
 */
import { CHAMBER_DEFAULTS, CHAMBER_FIELDS, chamberProblem, panelVolumeMm3, type ChamberField, type ChamberParams, type Storage } from '@/features/cad/documents/chamber';
import { arrangeStore, sideOrder, type Arrangement, type Building, type Outline, type Sides, type WallSide } from '@/lib/coldStore';

export const STORE_SIDES = ['both', 'left', 'right', 'lbank'] as const satisfies readonly Sides[];
export type StoreSides = (typeof STORE_SIDES)[number];

export const STORE_SIDE_LABELS: Record<StoreSides, string> = {
  both: 'Both sides of the passage (1 left, 2 right, …)',
  left: 'Left of the passage, as you walk in',
  right: 'Right of the passage, as you walk in',
  lbank: 'L-bank: four on the left, the rest along the far wall',
};

export type StoreGroup = 'building' | 'entrance' | 'chambers';

export interface StoreField extends Omit<ChamberField, 'group'> {
  group: StoreGroup;
}

export const STORE_GROUP_LABELS: Record<StoreGroup, string> = {
  building: 'Building, inside',
  entrance: 'Main door and passage',
  chambers: 'Chambers',
};

/** Limits follow lib/coldStore's building limits, in millimetres. */
export const STORE_FIELDS = [
  { key: 'bLength', label: 'Length, along the front', group: 'building', kind: 'length', min: 4000, max: 300_000 },
  { key: 'bWidth', label: 'Width, front to back', group: 'building', kind: 'length', min: 4000, max: 300_000 },
  { key: 'bHeight', label: 'Height, floor to roof', group: 'building', kind: 'length', min: 2000, max: 40_000 },
  { key: 'bWall', label: 'Wall and roof thickness', group: 'building', kind: 'length', min: 50, max: 1500 },
  { key: 'mainAt', label: 'Main door, from the left wall', group: 'entrance', kind: 'length', min: 0, max: 300_000, hint: 'Inside, to the door’s left edge, as you stand outside facing it.' },
  { key: 'mainWidth', label: 'Main door width', group: 'entrance', kind: 'length', min: 1000, max: 20_000 },
  { key: 'mainHeight', label: 'Main door height', group: 'entrance', kind: 'length', min: 2000, max: 40_000 },
  { key: 'passage', label: 'Passage width', group: 'entrance', kind: 'length', min: 2000, max: 12_000, hint: 'At least 3 m and the door’s width, as on the booking site.' },
  { key: 'count', label: 'How many chambers', group: 'chambers', kind: 'count', min: 1, max: 12, hint: 'All alike: each is set up below, as one chamber.' },
] as const satisfies readonly StoreField[];

/** A chamber's own settings, without its position: the store places it. */
export const STORE_CHAMBER_FIELDS = CHAMBER_FIELDS.filter((f) => f.group !== 'position');

type StoreNumberKey = (typeof STORE_FIELDS)[number]['key'];
type ChamberKeyNoPosition = (typeof STORE_CHAMBER_FIELDS)[number]['key'];

export type StoreParams = Record<StoreNumberKey | ChamberKeyNoPosition | 'x' | 'y' | 'z', number> & { sides: StoreSides; storage: Storage };

/** The example chamber's settings, without its position. */
const chamberStart = Object.fromEntries(STORE_CHAMBER_FIELDS.map((f) => [f.key, CHAMBER_DEFAULTS[f.key]])) as Record<ChamberKeyNoPosition, number>;

/**
 * Starting values: four of the example chambers, two each side of a 3.6 m
 * passage. Examples only, to replace with your own building and chambers.
 */
export const STORE_DEFAULTS: StoreParams = {
  ...chamberStart,
  storage: CHAMBER_DEFAULTS.storage,
  bLength: 28_000,
  bWidth: 18_000,
  bHeight: 8000,
  bWall: 150,
  mainAt: 12_200,
  mainWidth: 3600,
  mainHeight: 4500,
  passage: 3600,
  count: 4,
  sides: 'both',
  x: 0,
  y: 0,
  z: 0,
};

export function storeField(key: string): StoreField | ChamberField | undefined {
  return STORE_FIELDS.find((f) => f.key === key) ?? CHAMBER_FIELDS.find((f) => f.key === key);
}

const mm = (n: number) => `${Math.round(n).toLocaleString('en-IN')} mm`;

/** One chamber of the store, at its own origin, door wall facing −Y: the store turns and places it. */
export function storeChamber(p: StoreParams): ChamberParams {
  const out = { storage: p.storage } as ChamberParams;
  for (const f of CHAMBER_FIELDS) out[f.key] = f.group === 'position' ? 0 : p[f.key as ChamberKeyNoPosition];
  return out;
}

/** Why these values cannot make a store, in words; null when they can. Where chambers fit is told by the arrangement. */
export function storeProblem(p: StoreParams): string | null {
  if (p.mainAt + p.mainWidth > p.bLength) {
    return `The main door does not fit in the front wall: ${mm(p.mainAt)} from the left wall plus ${mm(p.mainWidth)} wide is more than the ${mm(p.bLength)} length.`;
  }
  if (p.mainHeight > p.bHeight) return `The main door is higher than the roof: ${mm(p.mainHeight)} against ${mm(p.bHeight)}.`;
  const outerHeight = p.floor + p.height + p.wall;
  if (outerHeight > p.bHeight) return `A chamber stands ${mm(outerHeight)} high with its panels, more than the ${mm(p.bHeight)} inside the building.`;
  return chamberProblem(storeChamber(p));
}

type Box = { min: [number, number, number]; max: [number, number, number] };

/** The building's walls and roof by formula: its outline less the space inside, less the main door opening through the front wall. */
export function buildingVolumeMm3(p: StoreParams): number {
  const t = p.bWall;
  return (p.bLength + 2 * t) * (p.bWidth + 2 * t) * (p.bHeight + t) - p.bLength * p.bWidth * p.bHeight - p.mainWidth * p.mainHeight * t;
}

/** Every panel in the store by formula: the building's, and each chamber's. */
export function storeVolumeMm3(p: StoreParams): number {
  return buildingVolumeMm3(p) + p.count * panelVolumeMm3(storeChamber(p));
}

/** The building's boxes, mm: its outline, the space inside (from the ground up), and the main door opening. */
export function storeBoxes(p: StoreParams): { outer: Box; inner: Box; door: Box } {
  const t = p.bWall;
  const inner: Box = { min: [p.x + t, p.y + t, p.z], max: [p.x + t + p.bLength, p.y + t + p.bWidth, p.z + p.bHeight] };
  return {
    outer: { min: [p.x, p.y, p.z], max: [p.x + p.bLength + 2 * t, p.y + p.bWidth + 2 * t, p.z + p.bHeight + t] },
    inner,
    // From just below the ground, so the opening never leaves a sill skin.
    door: { min: [inner.min[0] + p.mainAt, p.y - 1, p.z - 1], max: [inner.min[0] + p.mainAt + p.mainWidth, p.y + t + 1, p.z + p.mainHeight] },
  };
}

/** The chamber's outline on the floor when its door faces a given side of the passage. */
function outlineFor(p: StoreParams, side: WallSide): Outline {
  const deep = p.length + 2 * p.wall;
  const across = p.width + 2 * p.wall;
  const turned = side === 'left' || side === 'right';
  return { length: (turned ? deep : across) / 1000, width: (turned ? across : deep) / 1000, height: (p.floor + p.height + p.wall) / 1000, door: null };
}

export interface ChamberPlacement {
  index: number;
  name: string;
  /** The side of the passage, or the wall bank, it stands on. */
  side: WallSide;
  /** Inside the building, clear of the passage, the main door and the others. */
  fits: boolean;
  /** Turn about Z, degrees, from the chamber's own frame (door facing −Y), so its door faces the passage. */
  turn: 0 | 90 | 180 | -90;
  /** Where the chamber's own origin lands, mm: world = turn(local) + offset. */
  offset: [number, number, number];
  /** Its footprint in the building, mm, world. */
  footprint: { min: [number, number]; max: [number, number] };
}

const TURN: Record<WallSide, ChamberPlacement['turn']> = { back: 0, front: 180, left: 90, right: -90 };

/** A point of the chamber's own frame turned about Z. */
export function turnPoint(turn: number, x: number, y: number): [number, number] {
  switch (turn) {
    case 90:
      return [-y, x];
    case -90:
      return [y, -x];
    case 180:
      return [-x, -y];
    default:
      return [x, y];
  }
}

export interface StoreArrangement {
  placements: ChamberPlacement[];
  /** The passage from the main door, mm, world. */
  passage: { min: [number, number]; max: [number, number] };
  /** What is wrong, in words: chambers that do not fit, and why. */
  problems: string[];
  /** Said, not a fault: a chamber that crossed to the other side of the passage. */
  notes: string[];
}

/** Millimetres to the micrometre. */
const toMm = (v: number) => Math.round(v * 1000) / 1000;

const SIDE_WORDS: Record<WallSide, string> = { left: 'on the left of the passage', right: 'on the right of the passage', back: 'along the far wall', front: 'along the front wall' };

/** Where every chamber stands, by lib/coldStore's arrangeStore, turned and moved into the model. */
export function arrangeChambers(p: StoreParams): StoreArrangement {
  const building: Pick<Building, 'length' | 'width' | 'height' | 'unit' | 'passageWidth'> & { door: Building['door']; sides: Sides } = {
    unit: 'm',
    length: p.bLength / 1000,
    width: p.bWidth / 1000,
    height: p.bHeight / 1000,
    door: { wall: 'front', from: p.mainAt / 1000, width: p.mainWidth / 1000, height: p.mainHeight / 1000 },
    sides: p.sides,
    passageWidth: p.passage / 1000,
  };
  const chambers = Array.from({ length: p.count }, (_, i) => {
    const side = sideOrder(p.sides, i);
    return { key: `c${i + 1}`, name: `Chamber ${i + 1}`, outline: outlineFor(p, side) };
  });
  const result: Arrangement = arrangeStore(building, chambers);
  const { inner } = storeBoxes(p);
  const [ox, oy, oz] = inner.min;

  const placements: ChamberPlacement[] = chambers.map((c, i) => {
    const spot = result.spots[c.key];
    const side = spot.side ?? sideOrder(p.sides, i);
    const turn = TURN[side];
    // The chamber's own outline, turned; then moved so its corner nearest the building's front-left lands on the spot.
    const corners = [
      [0, 0],
      [p.width + 2 * p.wall, 0],
      [0, p.length + 2 * p.wall],
      [p.width + 2 * p.wall, p.length + 2 * p.wall],
    ].map(([x, y]) => turnPoint(turn, x, y));
    const minX = Math.min(...corners.map((c2) => c2[0]));
    const minY = Math.min(...corners.map((c2) => c2[1]));
    // lib/coldStore works in metres: back to millimetres, without float dust (28 − 12.2 is 15.7999… there).
    const fx = toMm(ox + spot.x * 1000);
    const fy = toMm(oy + spot.y * 1000);
    return {
      index: i,
      name: c.name,
      side,
      fits: spot.fits,
      turn,
      offset: [toMm(fx - minX), toMm(fy - minY), oz],
      footprint: { min: [fx, fy], max: [toMm(fx + spot.w * 1000), toMm(fy + spot.d * 1000)] },
    };
  });

  const problems: string[] = [];
  const notes: string[] = [];
  for (const pl of placements) {
    const intended = sideOrder(p.sides, pl.index);
    if (pl.side !== intended) notes.push(`${pl.name} is too big for ${SIDE_WORDS[intended]}, so it stands ${SIDE_WORDS[pl.side]}.`);
    if (!pl.fits) problems.push(`${pl.name} does not fit ${SIDE_WORDS[pl.side]}: it would stand outside the building, in the passage or the main door’s way, or across another chamber’s door. Make the building bigger, the chambers smaller, or use fewer chambers.`);
  }
  const r = result.passage.rect;
  return {
    placements,
    passage: { min: [toMm(ox + r.x * 1000), toMm(oy + r.y * 1000)], max: [toMm(ox + (r.x + r.w) * 1000), toMm(oy + (r.y + r.d) * 1000)] },
    problems,
    notes,
  };
}
