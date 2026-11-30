/**
 * Features: the parametric building blocks of a model.
 *
 * Primitives (box, cylinder) make a solid from numbers, and a sketch makes
 * a flat outline. A chamber is a whole cold-store room (documents/chamber.ts). Operations (extrude, revolve, boolean, shell, fillet,
 * chamfer, transform) make a solid from earlier features, which they name
 * by id: those are the model's dependencies (see graph.ts).
 *
 * The same schemas check parameters in the workspace, when a project file
 * is loaded, and again in the geometry worker, so a bad value is caught
 * before OpenCASCADE sees it.
 */
import { z } from 'zod';

import { CHAMBER_DEFAULTS, CHAMBER_FIELDS, chamberField, chamberProblem, STORAGES, type ChamberKey, type ChamberParams } from '@/features/cad/documents/chamber';
import { sketchProblem } from '@/features/cad/documents/sketch';
import { STORE_DEFAULTS, STORE_FIELDS, STORE_SIDES, storeField, storeProblem, type StoreParams } from '@/features/cad/documents/store';
import { formatMm, formatNumber, type LengthRules } from '@/features/cad/types/units';

export const FEATURE_TYPES = ['box', 'cylinder', 'sketch', 'extrude', 'revolve', 'boolean', 'shell', 'fillet', 'chamfer', 'transform', 'chamber', 'store'] as const;
export type FeatureType = (typeof FEATURE_TYPES)[number];
export type PrimitiveType = 'box' | 'cylinder';

/** Sizes: 0.1 mm to 1 km. */
export const SIZE_LIMITS = { minMm: 0.1, maxMm: 1_000_000 } as const satisfies LengthRules;

/** Positions and moves: within 1 km either side. */
export const POSITION_LIMITS = { minMm: -1_000_000, maxMm: 1_000_000, allowZero: true, allowNegative: true } as const satisfies LengthRules;

/** Wall thickness for Shell: 0.1 mm to 100 m. */
export const THICKNESS_LIMITS = { minMm: 0.1, maxMm: 100_000 } as const satisfies LengthRules;

/** Rotation: one full turn either way. */
export const ANGLE_LIMITS = { minDeg: -360, maxDeg: 360 } as const;

/** Revolve: from 1° to a full turn. */
export const TURN_LIMITS = { minDeg: 1, maxDeg: 360 } as const;

/** Corner radius of a sketch rectangle: 0 means square corners. */
export const CORNER_LIMITS = { minMm: 0, maxMm: 1_000_000, allowZero: true } as const satisfies LengthRules;

/** Polygon sketches: 3 to 64 corners. */
export const MIN_POLYGON_CORNERS = 3;
export const MAX_POLYGON_CORNERS = 64;

export const SKETCH_PLANES = ['XY', 'XZ', 'YZ'] as const;
export type SketchPlane = (typeof SKETCH_PLANES)[number];
export const SKETCH_PROFILES = ['rectangle', 'circle', 'polygon'] as const;
export type SketchProfile = (typeof SKETCH_PROFILES)[number];
export const EXTRUDE_DIRECTIONS = ['normal', 'reverse', 'both'] as const;
export type ExtrudeDirection = (typeof EXTRUDE_DIRECTIONS)[number];
export const REVOLVE_AXES = ['u', 'v'] as const;
export type RevolveAxis = (typeof REVOLVE_AXES)[number];

/** The most features one model holds for now. A cold-store layout needs far fewer. */
export const MAX_FEATURES = 500;
export const MAX_NAME_LENGTH = 60;
/** The most tool solids one Boolean takes. */
export const MAX_TOOLS = 20;

export const BOOLEAN_OPS = ['union', 'cut', 'intersect'] as const;
export type BooleanOp = (typeof BOOLEAN_OPS)[number];

/** Which face Shell leaves open. "none" makes a closed hollow: walls, floor and roof. */
export const OPEN_SIDES = ['none', 'top', 'bottom', 'front', 'back', 'left', 'right'] as const;
export type OpenSide = (typeof OPEN_SIDES)[number];

/**
 * Which edges Fillet and Chamfer work on, as rules rather than picked edges:
 * a rule still means the same edges after the solid is edited, where a
 * picked edge could vanish or change. Seams (where a curved face meets
 * itself, as on a cylinder's side) are never edges to round.
 */
export const EDGE_RULES = ['vertical', 'horizontal', 'top', 'bottom', 'all'] as const;
export type EdgeRule = (typeof EDGE_RULES)[number];

const size = z.number().min(SIZE_LIMITS.minMm).max(SIZE_LIMITS.maxMm);
const position = z.number().min(POSITION_LIMITS.minMm).max(POSITION_LIMITS.maxMm);
const thickness = z.number().min(THICKNESS_LIMITS.minMm).max(THICKNESS_LIMITS.maxMm);
const angle = z.number().min(ANGLE_LIMITS.minDeg).max(ANGLE_LIMITS.maxDeg);
const turn = z.number().min(TURN_LIMITS.minDeg).max(TURN_LIMITS.maxDeg);
const corner = z.number().min(CORNER_LIMITS.minMm).max(CORNER_LIMITS.maxMm);
const ref = z.string().min(1).max(64);

export const BoxParamsSchema = z.strictObject({ length: size, width: size, height: size, x: position, y: position, z: position });
export const CylinderParamsSchema = z.strictObject({ radius: size, height: size, x: position, y: position, z: position });
const sketchBase = { plane: z.enum(SKETCH_PLANES), offset: position };

/** A closed 2D profile on a datum plane. (u, v) are the plane's own axes; see documents/sketch.ts. */
export const SketchParamsSchema = z.discriminatedUnion('profile', [
  z.strictObject({ ...sketchBase, profile: z.literal('rectangle'), u: position, v: position, width: size, height: size, cornerRadius: corner }),
  z.strictObject({ ...sketchBase, profile: z.literal('circle'), u: position, v: position, radius: size }),
  /** Corners as a flat list: u1, v1, u2, v2, … */
  z.strictObject({ ...sketchBase, profile: z.literal('polygon'), points: z.array(position).min(MIN_POLYGON_CORNERS * 2).max(MAX_POLYGON_CORNERS * 2) }),
]);
export const ExtrudeParamsSchema = z.strictObject({ target: ref, distance: size, direction: z.enum(EXTRUDE_DIRECTIONS) });
export const RevolveParamsSchema = z.strictObject({ target: ref, axis: z.enum(REVOLVE_AXES), angle: turn });
export const BooleanParamsSchema = z.strictObject({ op: z.enum(BOOLEAN_OPS), target: ref, tools: z.array(ref).min(1).max(MAX_TOOLS) });
export const ShellParamsSchema = z.strictObject({ target: ref, thickness, open: z.enum(OPEN_SIDES) });
export const FilletParamsSchema = z.strictObject({ target: ref, radius: size, edges: z.enum(EDGE_RULES) });
export const ChamferParamsSchema = z.strictObject({ target: ref, distance: size, edges: z.enum(EDGE_RULES) });
/** Built from the field table in documents/chamber.ts, so the form, the messages and the checks share one set of limits. */
export const ChamberParamsSchema = z.strictObject({
  ...(Object.fromEntries(
    CHAMBER_FIELDS.map((f) => {
      const n = z.number().min(f.min).max(f.max);
      return [f.key, f.kind === 'count' ? n.int() : n];
    }),
  ) as Record<ChamberKey, z.ZodNumber>),
  storage: z.enum(STORAGES),
});
/** A cold store: its building and entrance, how many chambers and on which sides, and the chamber's own settings. */
export const StoreParamsSchema = z.strictObject({
  ...(Object.fromEntries(
    [...STORE_FIELDS, ...CHAMBER_FIELDS].map((f) => {
      const n = z.number().min(f.min).max(f.max);
      return [f.key, f.kind === 'count' ? n.int() : n];
    }),
  ) as Record<Exclude<keyof StoreParams, 'sides' | 'storage'>, z.ZodNumber>),
  sides: z.enum(STORE_SIDES),
  storage: z.enum(STORAGES),
});
export const TransformParamsSchema = z.strictObject({ target: ref, dx: position, dy: position, dz: position, rotateZ: angle });

export const PARAMS_SCHEMAS = {
  box: BoxParamsSchema,
  cylinder: CylinderParamsSchema,
  sketch: SketchParamsSchema,
  extrude: ExtrudeParamsSchema,
  revolve: RevolveParamsSchema,
  boolean: BooleanParamsSchema,
  shell: ShellParamsSchema,
  fillet: FilletParamsSchema,
  chamfer: ChamferParamsSchema,
  transform: TransformParamsSchema,
  chamber: ChamberParamsSchema,
  store: StoreParamsSchema,
} as const;

export type BoxParams = z.infer<typeof BoxParamsSchema>;
export type CylinderParams = z.infer<typeof CylinderParamsSchema>;
export type SketchParams = z.infer<typeof SketchParamsSchema>;
export type ExtrudeParams = z.infer<typeof ExtrudeParamsSchema>;
export type RevolveParams = z.infer<typeof RevolveParamsSchema>;
export type BooleanParams = z.infer<typeof BooleanParamsSchema>;
export type ShellParams = z.infer<typeof ShellParamsSchema>;
export type FilletParams = z.infer<typeof FilletParamsSchema>;
export type ChamferParams = z.infer<typeof ChamferParamsSchema>;
export type TransformParams = z.infer<typeof TransformParamsSchema>;
export type { ChamberParams, StoreParams };

const common = {
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(MAX_NAME_LENGTH),
  visible: z.boolean(),
  /** A material from the component library, once it exists. Kept so files written now stay valid then. */
  material: z.string().min(1).max(64).optional(),
};

export const FeatureSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...common, type: z.literal('box'), params: BoxParamsSchema }),
  z.strictObject({ ...common, type: z.literal('cylinder'), params: CylinderParamsSchema }),
  z.strictObject({ ...common, type: z.literal('sketch'), params: SketchParamsSchema }),
  z.strictObject({ ...common, type: z.literal('extrude'), params: ExtrudeParamsSchema }),
  z.strictObject({ ...common, type: z.literal('revolve'), params: RevolveParamsSchema }),
  z.strictObject({ ...common, type: z.literal('boolean'), params: BooleanParamsSchema }),
  z.strictObject({ ...common, type: z.literal('shell'), params: ShellParamsSchema }),
  z.strictObject({ ...common, type: z.literal('fillet'), params: FilletParamsSchema }),
  z.strictObject({ ...common, type: z.literal('chamfer'), params: ChamferParamsSchema }),
  z.strictObject({ ...common, type: z.literal('transform'), params: TransformParamsSchema }),
  z.strictObject({ ...common, type: z.literal('chamber'), params: ChamberParamsSchema }),
  z.strictObject({ ...common, type: z.literal('store'), params: StoreParamsSchema }),
]);

export type Feature = z.infer<typeof FeatureSchema>;
export type BoxFeature = Extract<Feature, { type: 'box' }>;
export type CylinderFeature = Extract<Feature, { type: 'cylinder' }>;
export type SketchFeature = Extract<Feature, { type: 'sketch' }>;
export type ExtrudeFeature = Extract<Feature, { type: 'extrude' }>;
export type RevolveFeature = Extract<Feature, { type: 'revolve' }>;
export type BooleanFeature = Extract<Feature, { type: 'boolean' }>;
export type ShellFeature = Extract<Feature, { type: 'shell' }>;
export type FilletFeature = Extract<Feature, { type: 'fillet' }>;
export type ChamferFeature = Extract<Feature, { type: 'chamfer' }>;
export type TransformFeature = Extract<Feature, { type: 'transform' }>;
export type ChamberFeature = Extract<Feature, { type: 'chamber' }>;
export type StoreFeature = Extract<Feature, { type: 'store' }>;

/** Parameters while a form is open: numbers, ids, lists of ids, or a polygon's flat list of corner coordinates. */
export type ParamValue = number | string | string[] | number[];
export type ParamRecord = Record<string, ParamValue>;

export interface ParamField {
  key: string;
  label: string;
  kind: 'size' | 'position' | 'thickness' | 'angle' | 'turn' | 'corner';
}

export interface FeatureInfo {
  label: string;
  /** Number fields, in the order the form shows them. Operations also have their own pickers. */
  fields: readonly ParamField[];
  defaults: Readonly<ParamRecord>;
  hint: string;
}

export const BOOLEAN_LABELS: Record<BooleanOp, string> = { union: 'Union', cut: 'Cut', intersect: 'Intersect' };

export const BOOLEAN_HINTS: Record<BooleanOp, string> = {
  union: 'Joins the solids into one.',
  cut: 'Removes the tools from the target, for example a door opening from a wall.',
  intersect: 'Keeps only the space the target and the tools share.',
};

export const OPEN_SIDE_LABELS: Record<OpenSide, string> = {
  none: 'None: closed walls, floor and roof',
  top: 'Top (+Z)',
  bottom: 'Bottom (−Z)',
  front: 'Front (−Y)',
  back: 'Back (+Y)',
  left: 'Left (−X)',
  right: 'Right (+X)',
};

export const EDGE_RULE_LABELS: Record<EdgeRule, string> = {
  vertical: 'Vertical edges (wall corners)',
  horizontal: 'Horizontal edges',
  top: 'Edges round the top',
  bottom: 'Edges round the bottom',
  all: 'All edges',
};

/** "vertical edges", for messages. */
export const EDGE_RULE_WORDS: Record<EdgeRule, string> = {
  vertical: 'vertical edges',
  horizontal: 'horizontal edges',
  top: 'edges round its top',
  bottom: 'edges round its bottom',
  all: 'edges',
};

export const FEATURE_INFO: Record<FeatureType, FeatureInfo> = {
  box: {
    label: 'Box',
    fields: [
      { key: 'length', label: 'Length (X)', kind: 'size' },
      { key: 'width', label: 'Width (Y)', kind: 'size' },
      { key: 'height', label: 'Height (Z)', kind: 'size' },
      { key: 'x', label: 'Corner X', kind: 'position' },
      { key: 'y', label: 'Corner Y', kind: 'position' },
      { key: 'z', label: 'Corner Z', kind: 'position' },
    ],
    defaults: { length: 2000, width: 1000, height: 1000, x: 0, y: 0, z: 0 },
    hint: 'The corner with the smallest X, Y and Z. The box grows from there along +X, +Y and +Z.',
  },
  cylinder: {
    label: 'Cylinder',
    fields: [
      { key: 'radius', label: 'Radius', kind: 'size' },
      { key: 'height', label: 'Height (Z)', kind: 'size' },
      { key: 'x', label: 'Centre X', kind: 'position' },
      { key: 'y', label: 'Centre Y', kind: 'position' },
      { key: 'z', label: 'Base Z', kind: 'position' },
    ],
    defaults: { radius: 500, height: 1000, x: 0, y: 0, z: 0 },
    hint: 'The centre of the base circle. The cylinder stands upright along +Z.',
  },
  sketch: {
    label: 'Sketch',
    fields: [
      { key: 'offset', label: 'Plane position', kind: 'position' },
      { key: 'u', label: 'U', kind: 'position' },
      { key: 'v', label: 'V', kind: 'position' },
      { key: 'width', label: 'Width (along U)', kind: 'size' },
      { key: 'height', label: 'Height (along V)', kind: 'size' },
      { key: 'cornerRadius', label: 'Corner radius', kind: 'corner' },
      { key: 'radius', label: 'Radius', kind: 'size' },
    ],
    defaults: { plane: 'XY', offset: 0, profile: 'rectangle', u: 0, v: 0, width: 2000, height: 1000, cornerRadius: 0 },
    hint: 'A closed outline on a datum plane, sized by typed values. Geometric constraints (parallel, tangent, equal) are not available: OpenCASCADE has no sketch solver.',
  },
  extrude: {
    label: 'Extrude',
    fields: [{ key: 'distance', label: 'Distance', kind: 'size' }],
    defaults: { target: '', distance: 1000, direction: 'normal' },
    hint: 'Pushes a sketch straight out into a solid. The sketch becomes part of it: edit the sketch and the solid follows.',
  },
  revolve: {
    label: 'Revolve',
    fields: [{ key: 'angle', label: 'Angle', kind: 'turn' }],
    defaults: { target: '', axis: 'v', angle: 360 },
    hint: 'Spins a sketch about one of its plane\'s axes into a solid: tanks, domes, funnels. The whole outline must lie on one side of the axis.',
  },
  boolean: {
    label: 'Boolean',
    fields: [],
    defaults: { op: 'cut', target: '', tools: [] },
    hint: 'The target and tools become part of the result: edit them in the model tree and the result follows.',
  },
  shell: {
    label: 'Shell',
    fields: [{ key: 'thickness', label: 'Wall thickness', kind: 'thickness' }],
    defaults: { target: '', thickness: 100, open: 'none' },
    hint: 'Walls grow inward, so the outer size stays the same. Hollow a solid before cutting openings into it.',
  },
  fillet: {
    label: 'Fillet',
    fields: [{ key: 'radius', label: 'Radius', kind: 'size' }],
    defaults: { target: '', radius: 100, edges: 'vertical' },
    hint: 'Rounds the chosen edges of a solid. Outside corners lose material and inside corners gain it.',
  },
  chamfer: {
    label: 'Chamfer',
    fields: [{ key: 'distance', label: 'Distance', kind: 'size' }],
    defaults: { target: '', distance: 50, edges: 'vertical' },
    hint: 'Bevels the chosen edges of a solid with a flat face set back the same distance on both sides (45°).',
  },
  transform: {
    label: 'Move',
    fields: [
      { key: 'dx', label: 'Move X', kind: 'position' },
      { key: 'dy', label: 'Move Y', kind: 'position' },
      { key: 'dz', label: 'Move Z', kind: 'position' },
      { key: 'rotateZ', label: 'Rotate about Z', kind: 'angle' },
    ],
    defaults: { target: '', dx: 0, dy: 0, dz: 0, rotateZ: 0 },
    hint: 'Turns the solid about a vertical line through the centre of its footprint, then moves it.',
  },
  chamber: {
    label: 'Chamber',
    // The chamber has its own form, grouped by topic (components/ChamberFields.tsx).
    fields: [],
    defaults: CHAMBER_DEFAULTS,
    hint: 'An insulated cold-store room with a door, laid out with stacks of bins the way Kashroot lays out real chambers. The starting values are examples: replace them with your own bins and sizes.',
  },
  store: {
    label: 'Cold store',
    // The store has its own form (components/ChamberPanel.tsx).
    fields: [],
    defaults: STORE_DEFAULTS,
    hint: 'A building with a main door and chambers along the passage from it, arranged by the same rules as the booking site. The starting values are examples: replace them with your own building and chambers.',
  },
};

/** What a feature is called in menus and new names: "Box", "Cut", "Shell". */
export function featureLabel(feature: { type: FeatureType; params: unknown }): string {
  if (feature.type === 'boolean') return BOOLEAN_LABELS[(feature.params as { op: BooleanOp }).op] ?? 'Boolean';
  return FEATURE_INFO[feature.type].label;
}

export type ParamsResult = { ok: true; params: ParamRecord } | { ok: false; error: string };

function fieldRange(field: ParamField): string {
  if (field.kind === 'angle') return `${ANGLE_LIMITS.minDeg}° and ${ANGLE_LIMITS.maxDeg}°`;
  if (field.kind === 'turn') return `${TURN_LIMITS.minDeg}° and ${TURN_LIMITS.maxDeg}°`;
  const limits = field.kind === 'size' ? SIZE_LIMITS : field.kind === 'thickness' ? THICKNESS_LIMITS : field.kind === 'corner' ? CORNER_LIMITS : POSITION_LIMITS;
  return `${formatMm(limits.minMm)} and ${formatMm(limits.maxMm)}`;
}

/** Check a full parameter set for a feature type, naming what is wrong in words. */
export function validateParams(type: FeatureType, params: Record<string, unknown>): ParamsResult {
  const result = PARAMS_SCHEMAS[type].safeParse(params);
  if (result.success) {
    const problem = type === 'sketch' ? sketchProblem(result.data as SketchParams) : type === 'chamber' ? chamberProblem(result.data as ChamberParams) : type === 'store' ? storeProblem(result.data as StoreParams) : null;
    return problem ? { ok: false, error: problem } : { ok: true, params: result.data as ParamRecord };
  }
  const issue = result.error.issues[0];
  const key = String(issue?.path[0] ?? '');
  const own = type === 'chamber' ? chamberField(key) : type === 'store' ? storeField(key) : undefined;
  if (own) {
    const unit = own.kind === 'mass' ? ' kg' : own.kind === 'count' ? '' : ' mm';
    const whole = own.kind === 'count' ? 'a whole number ' : '';
    return { ok: false, error: `${own.label} must be ${whole}between ${formatNumber(own.min)}${unit} and ${formatNumber(own.max)}${unit}.` };
  }
  const field = FEATURE_INFO[type].fields.find((f) => f.key === key);
  if (field) return { ok: false, error: `${field.label} must be between ${fieldRange(field)}.` };
  if (key === 'tools') {
    return issue?.code === 'too_big'
      ? { ok: false, error: `Pick at most ${MAX_TOOLS} tool solids at a time.` }
      : { ok: false, error: 'Pick at least one tool solid.' };
  }
  if (key === 'points') return { ok: false, error: `A polygon needs ${MIN_POLYGON_CORNERS} to ${MAX_POLYGON_CORNERS} corners, each within ${formatMm(POSITION_LIMITS.maxMm)} of the origin.` };
  if (key === 'target') return { ok: false, error: type === 'extrude' || type === 'revolve' ? 'Pick the sketch to use.' : 'Pick the solid to work on.' };
  if (['op', 'open', 'plane', 'profile', 'direction', 'axis', 'edges', 'sides', 'storage'].includes(key)) return { ok: false, error: 'Choose one of the listed options.' };
  return { ok: false, error: `These ${FEATURE_INFO[type].label.toLowerCase()} settings are not valid.` };
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value as object).sort().map((k) => [k, canonical((value as Record<string, unknown>)[k])]));
  }
  return value;
}

/**
 * What decides a feature's own shape: its type and parameters. Name,
 * visibility and material are left out, since changing them never changes
 * geometry. (The worker adds the keys of a feature's inputs on top of this.)
 */
export function featureKey(feature: Pick<Feature, 'type' | 'params'>): string {
  return JSON.stringify([feature.type, canonical(feature.params)]);
}

/** A stable, unique id such as "f-3k9x0q2m7a". */
export function newFeatureId(): string {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return `f-${Array.from(bytes, (b) => (b % 36).toString(36)).join('')}`;
}

/** "Cut 3": one more than the highest number already used with that base name. */
export function nextFeatureName(base: string, features: readonly Pick<Feature, 'name'>[]): string {
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^${escaped} (\\d+)$`);
  const used = features.map((f) => Number(pattern.exec(f.name)?.[1] ?? 0));
  return `${base} ${Math.max(0, ...used) + 1}`;
}
