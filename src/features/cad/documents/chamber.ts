/**
 * The cold-store chamber feature: what its parameters are, their limits, and
 * the checks on how they fit together. Pure, with no geometry kernel and no
 * layout code, so the geometry worker can load it cheaply.
 *
 * A chamber is an insulated room: wall and roof panels of one thickness, an
 * insulated floor (or none), and a door in the front wall. It is placed by
 * its outer front-left-bottom corner. Inside, the door wall faces −Y: the
 * length runs from the door to the back wall along +Y, the width from the
 * left wall to the right wall along +X, as you stand in the door facing in.
 * The stacks of bins inside are laid out by modules/coldstore/layout.ts.
 *
 * Every starting value is only that: a value to replace with the designer's
 * own bins and sizes. Nothing here is a standard, and nothing estimates
 * refrigeration load or thermal performance.
 */

export type ChamberGroup = 'inside' | 'panels' | 'door' | 'bins' | 'spacing' | 'weight' | 'coolers' | 'position';

/**
 * What a chamber holds, as on the booking site: bins or crates stacked on
 * the floor, or loose apple cartons on racked places (a base with cartons
 * in layers). The site's 3D twin draws racking only for cartons.
 */
export const STORAGES = ['bins', 'cartons'] as const;
export type Storage = (typeof STORAGES)[number];
export const STORAGE_LABELS: Record<Storage, string> = {
  bins: 'Bins or crates, stacked on the floor',
  cartons: 'Apple cartons on racked places',
};

export interface ChamberField {
  key: string;
  label: string;
  /** The label when the chamber holds cartons. */
  cartonLabel?: string;
  /** Shown only for this kind of storage. */
  only?: Storage;
  group: ChamberGroup;
  /** Lengths are millimetres; counts are whole numbers; mass is kilograms. */
  kind: 'length' | 'position' | 'count' | 'mass';
  min: number;
  max: number;
  /** Shown under the field. */
  hint?: string;
}

export const CHAMBER_GROUP_LABELS: Record<ChamberGroup, string> = {
  inside: 'Inside the chamber',
  panels: 'Insulated panels',
  door: 'Door in the front wall',
  bins: 'What is stored',
  spacing: 'Walkway and air gaps',
  weight: 'Weight',
  coolers: 'Cooling units',
  position: 'Position',
};

/** Limits follow lib/coldLayout's own checks, in millimetres, so a value it would refuse is refused here first. */
export const CHAMBER_FIELDS = [
  { key: 'length', label: 'Length, door to back wall', group: 'inside', kind: 'length', min: 2000, max: 200_000 },
  { key: 'width', label: 'Width, wall to wall', group: 'inside', kind: 'length', min: 2000, max: 200_000 },
  { key: 'height', label: 'Height, floor to ceiling', group: 'inside', kind: 'length', min: 1000, max: 30_000 },
  { key: 'wall', label: 'Wall and roof panels', group: 'panels', kind: 'length', min: 20, max: 500 },
  { key: 'floor', label: 'Floor insulation', group: 'panels', kind: 'length', min: 0, max: 500, hint: '0 for none.' },
  { key: 'doorAt', label: 'From the left wall', group: 'door', kind: 'length', min: 0, max: 200_000, hint: 'Inside, to the door’s left edge, as you stand in the door facing in.' },
  { key: 'doorWidth', label: 'Door width', group: 'door', kind: 'length', min: 500, max: 20_000 },
  { key: 'doorHeight', label: 'Door height', group: 'door', kind: 'length', min: 1000, max: 30_000 },
  { key: 'binL', label: 'Bin length', cartonLabel: 'Carton length', group: 'bins', kind: 'length', min: 100, max: 2000 },
  { key: 'binW', label: 'Bin width', cartonLabel: 'Carton width', group: 'bins', kind: 'length', min: 100, max: 2000 },
  { key: 'binH', label: 'Bin height', cartonLabel: 'Carton height', group: 'bins', kind: 'length', min: 50, max: 2000 },
  { key: 'placeL', label: 'Place length', group: 'bins', kind: 'length', min: 200, max: 5000, only: 'cartons', hint: 'The base one stack of cartons stands on, in its rack.' },
  { key: 'placeW', label: 'Place width', group: 'bins', kind: 'length', min: 200, max: 5000, only: 'cartons' },
  { key: 'base', label: 'Base height', group: 'bins', kind: 'length', min: 0, max: 1000, only: 'cartons', hint: 'The pallet or deck under the first layer. 0 for none.' },
  { key: 'stackHigh', label: 'Bins in a stack', cartonLabel: 'Cartons on a place', group: 'bins', kind: 'count', min: 0, max: 5000, hint: '0 fills each stack as high as fits under the ceiling.' },
  { key: 'aisle', label: 'Walkway from the door', group: 'spacing', kind: 'length', min: 0, max: 10_000, hint: '0 for none.' },
  { key: 'wallGap', label: 'Air gap at the walls', group: 'spacing', kind: 'length', min: 0, max: 10_000 },
  { key: 'stackGap', label: 'Gap between stacks', group: 'spacing', kind: 'length', min: 0, max: 10_000 },
  { key: 'topGap', label: 'Air gap under the ceiling', group: 'spacing', kind: 'length', min: 0, max: 10_000 },
  { key: 'doorGap', label: 'Clear floor inside the door', group: 'spacing', kind: 'length', min: 0, max: 10_000 },
  { key: 'kgPerBin', label: 'Kg in one bin', cartonLabel: 'Kg in one carton', group: 'weight', kind: 'mass', min: 0, max: 1500, hint: 'From your own bins or cartons and fruit. 0 leaves tonnes out.' },
  { key: 'coolers', label: 'Units on the back wall', group: 'coolers', kind: 'count', min: 0, max: 8, hint: 'Drawn to size under the ceiling. Their cooling is not estimated.' },
  { key: 'coolerL', label: 'Unit length, along the wall', group: 'coolers', kind: 'length', min: 100, max: 10_000 },
  { key: 'coolerD', label: 'Unit depth, from the wall', group: 'coolers', kind: 'length', min: 100, max: 5000 },
  { key: 'coolerH', label: 'Unit height', group: 'coolers', kind: 'length', min: 100, max: 5000 },
  { key: 'x', label: 'Corner X', group: 'position', kind: 'position', min: -1_000_000, max: 1_000_000 },
  { key: 'y', label: 'Corner Y', group: 'position', kind: 'position', min: -1_000_000, max: 1_000_000 },
  { key: 'z', label: 'Corner Z', group: 'position', kind: 'position', min: -1_000_000, max: 1_000_000, hint: 'The outer corner at the front, left and bottom.' },
] as const satisfies readonly ChamberField[];

export type ChamberKey = (typeof CHAMBER_FIELDS)[number]['key'];
export type ChamberParams = Record<ChamberKey, number> & { storage: Storage };

/** Starting values to show a layout straight away. Replace them with your own bins and sizes. */
export const CHAMBER_DEFAULTS: ChamberParams = {
  length: 12_000,
  width: 8000,
  height: 6000,
  wall: 100,
  floor: 100,
  doorAt: 2800,
  doorWidth: 2400,
  doorHeight: 3000,
  storage: 'bins',
  placeL: 1200,
  placeW: 1000,
  base: 150,
  binL: 1200,
  binW: 1000,
  binH: 800,
  stackHigh: 0,
  aisle: 3000,
  wallGap: 300,
  stackGap: 100,
  topGap: 600,
  doorGap: 1000,
  kgPerBin: 0,
  coolers: 2,
  coolerL: 3000,
  coolerD: 800,
  coolerH: 600,
  x: 0,
  y: 0,
  z: 0,
};

/** Example sizes for each kind of storage, put in when the kind changes. Examples only, to replace with your own. */
export const STORAGE_EXAMPLES: Record<Storage, Partial<ChamberParams>> = {
  bins: { binL: 1200, binW: 1000, binH: 800, stackHigh: 0 },
  cartons: { binL: 500, binW: 300, binH: 300, placeL: 1200, placeW: 1000, base: 150, stackHigh: 0 },
};

/** Another kind of storage, with its example unit sizes; the room, door and spacing stay. */
export function switchStorage<P extends ChamberParams>(p: P, storage: Storage): P {
  return p.storage === storage ? p : { ...p, ...STORAGE_EXAMPLES[storage], storage };
}

/** The words for what is stored: "bin", "bins", "Bins". */
export function unitWords(storage: Storage): { one: string; many: string } {
  return storage === 'cartons' ? { one: 'carton', many: 'cartons' } : { one: 'bin', many: 'bins' };
}

export function chamberField(key: string): (typeof CHAMBER_FIELDS)[number] | undefined {
  return CHAMBER_FIELDS.find((f) => f.key === key);
}

const mm = (n: number) => `${Math.round(n).toLocaleString('en-IN')} mm`;

/** Why these values cannot make a chamber, in words; null when they can. */
export function chamberProblem(p: ChamberParams): string | null {
  // A bin or crate is its own base, and coldLayout needs a base of at least 200 mm.
  if (p.storage === 'bins' && (p.binL < 200 || p.binW < 200)) return 'A bin or crate must be at least 200 mm long and wide.';
  if (p.doorAt + p.doorWidth > p.width) {
    return `The door does not fit in the front wall: ${mm(p.doorAt)} from the left wall plus ${mm(p.doorWidth)} wide is more than the ${mm(p.width)} width.`;
  }
  if (p.doorHeight > p.height) return `The door is higher than the ceiling: ${mm(p.doorHeight)} against ${mm(p.height)}.`;
  if (p.coolers > 0) {
    if (p.coolers * p.coolerL > p.width) return `${p.coolers} cooling units ${mm(p.coolerL)} long do not fit along the ${mm(p.width)} back wall.`;
    if (p.coolerH >= p.height) return `The cooling units are as high as the chamber (${mm(p.height)}).`;
    if (p.coolerD >= p.length) return `The cooling units are deeper than the chamber is long (${mm(p.length)}).`;
  }
  return null;
}

type Box = { min: [number, number, number]; max: [number, number, number] };

/**
 * The boxes the chamber's solid is made from, in millimetres: the outer
 * panels' outline, the room inside, and the door opening (through the front
 * wall, from the inside floor up).
 */
export function chamberBoxes(p: ChamberParams): { outer: Box; inner: Box; door: Box } {
  const t = p.wall;
  const inner: Box = { min: [p.x + t, p.y + t, p.z + p.floor], max: [p.x + t + p.width, p.y + t + p.length, p.z + p.floor + p.height] };
  return {
    outer: { min: [p.x, p.y, p.z], max: [p.x + p.width + 2 * t, p.y + p.length + 2 * t, p.z + p.floor + p.height + t] },
    inner,
    // 1 mm past both faces of the wall, so the cut never leaves a skin.
    door: { min: [inner.min[0] + p.doorAt, p.y - 1, inner.min[2]], max: [inner.min[0] + p.doorAt + p.doorWidth, p.y + t + 1, inner.min[2] + p.doorHeight] },
  };
}

/** The panels' volume, by formula: the outline, less the room, less the door opening through one wall. */
export function panelVolumeMm3(p: ChamberParams): number {
  const outer = (p.width + 2 * p.wall) * (p.length + 2 * p.wall) * (p.floor + p.height + p.wall);
  return outer - p.width * p.length * p.height - p.doorWidth * p.doorHeight * p.wall;
}

/** The cooling units, as boxes hung under the ceiling against the back wall, spread evenly along it. */
export function coolerBoxes(p: ChamberParams): Box[] {
  const { inner } = chamberBoxes(p);
  return Array.from({ length: p.coolers }, (_, i) => {
    const centre = inner.min[0] + (p.width * (i + 0.5)) / p.coolers;
    return {
      min: [centre - p.coolerL / 2, inner.max[1] - p.coolerD, inner.max[2] - p.coolerH],
      max: [centre + p.coolerL / 2, inner.max[1], inner.max[2]],
    };
  });
}
