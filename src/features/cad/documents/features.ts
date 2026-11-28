/**
 * Features: the parametric building blocks of a model.
 *
 * Phase 2 has two primitives, box and cylinder. Each feature has a stable id,
 * a name, typed parameters in millimetres and a visibility flag. The full
 * versioned document (dependencies, transforms, materials, migrations)
 * arrives in phase 3; these types are its starting point.
 *
 * The same schema checks parameters in the workspace and again in the
 * geometry worker, so a bad value is caught before OpenCASCADE sees it.
 */
import { z } from 'zod';

import { formatMm, type LengthRules } from '@/features/cad/types/units';

export type FeatureType = 'box' | 'cylinder';

/** Sizes: 0.1 mm to 1 km. */
export const SIZE_LIMITS = { minMm: 0.1, maxMm: 1_000_000 } as const satisfies LengthRules;

/** Positions: within 1 km of the origin, either side. */
export const POSITION_LIMITS = { minMm: -1_000_000, maxMm: 1_000_000, allowZero: true, allowNegative: true } as const satisfies LengthRules;

/** The most features one model holds for now. A cold-store layout needs far fewer. */
export const MAX_FEATURES = 500;
export const MAX_NAME_LENGTH = 60;

const size = z.number().min(SIZE_LIMITS.minMm).max(SIZE_LIMITS.maxMm);
const position = z.number().min(POSITION_LIMITS.minMm).max(POSITION_LIMITS.maxMm);

export const BoxParamsSchema = z.strictObject({ length: size, width: size, height: size, x: position, y: position, z: position });
export const CylinderParamsSchema = z.strictObject({ radius: size, height: size, x: position, y: position, z: position });

export type BoxParams = z.infer<typeof BoxParamsSchema>;
export type CylinderParams = z.infer<typeof CylinderParamsSchema>;

const common = {
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(MAX_NAME_LENGTH),
  visible: z.boolean(),
};

export const FeatureSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...common, type: z.literal('box'), params: BoxParamsSchema }),
  z.strictObject({ ...common, type: z.literal('cylinder'), params: CylinderParamsSchema }),
]);

export type Feature = z.infer<typeof FeatureSchema>;
export type BoxFeature = Extract<Feature, { type: 'box' }>;
export type CylinderFeature = Extract<Feature, { type: 'cylinder' }>;

export interface ParamField {
  key: string;
  label: string;
  kind: 'size' | 'position';
}

export interface FeatureInfo {
  label: string;
  fields: readonly ParamField[];
  defaults: Readonly<Record<string, number>>;
  /** What the position fields locate. */
  positionHint: string;
}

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
    positionHint: 'The corner with the smallest X, Y and Z. The box grows from there along +X, +Y and +Z.',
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
    positionHint: 'The centre of the base circle. The cylinder stands upright along +Z.',
  },
};

export type ParamsResult = { ok: true; params: Record<string, number> } | { ok: false; error: string };

/** Check a full parameter set for a feature type, naming the field that is wrong. */
export function validateParams(type: FeatureType, params: Record<string, unknown>): ParamsResult {
  const schema = type === 'box' ? BoxParamsSchema : CylinderParamsSchema;
  const result = schema.safeParse(params);
  if (result.success) return { ok: true, params: result.data };
  const issue = result.error.issues[0];
  const key = String(issue?.path[0] ?? '');
  const field = FEATURE_INFO[type].fields.find((f) => f.key === key);
  if (!field) return { ok: false, error: `These ${FEATURE_INFO[type].label.toLowerCase()} settings are not valid.` };
  const limits = field.kind === 'size' ? SIZE_LIMITS : POSITION_LIMITS;
  return { ok: false, error: `${field.label} must be between ${formatMm(limits.minMm)} and ${formatMm(limits.maxMm)}.` };
}

/**
 * What decides a feature's shape. Two features with the same key give the
 * same solid, so the worker can skip rebuilding. Name and visibility are
 * left out: changing them never changes geometry.
 */
export function featureKey(feature: Pick<Feature, 'type' | 'params'>): string {
  const params = feature.params as Record<string, number>;
  return JSON.stringify([feature.type, ...FEATURE_INFO[feature.type].fields.map((f) => params[f.key])]);
}

/** A stable, unique id such as "f-3k9x0q2m7a". */
export function newFeatureId(): string {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return `f-${Array.from(bytes, (b) => (b % 36).toString(36)).join('')}`;
}

/** "Box 3": one more than the highest number already used for that type. */
export function nextFeatureName(type: FeatureType, features: readonly Pick<Feature, 'type' | 'name'>[]): string {
  const label = FEATURE_INFO[type].label;
  const pattern = new RegExp(`^${label} (\\d+)$`);
  const used = features.filter((f) => f.type === type).map((f) => Number(pattern.exec(f.name)?.[1] ?? 0));
  return `${label} ${Math.max(0, ...used) + 1}`;
}
