/**
 * The feature evaluator: turns the model's features into solids, in model
 * order, rebuilding only what changed.
 *
 * A feature's cache key is its own parameters plus the keys of its inputs,
 * so editing a box rebuilds the Cut made from it, and the Shell made from
 * that Cut, and nothing else.
 *
 * It keeps the last good solid of each feature. When a rebuild fails, that
 * solid stays (the workspace keeps showing it) and the feature reports the
 * error. Features built from a failed input fail too, saying which input,
 * instead of quietly using stale geometry. Every OpenCASCADE object it
 * drops is deleted, because the kernel's memory is not garbage-collected.
 */
import type { Shape3D } from 'replicad';

import { FeatureSchema, featureKey, type Feature } from '@/features/cad/documents/features';
import { featureInputs } from '@/features/cad/documents/graph';
import { describeKernelError, type KernelError } from '@/features/cad/engine/errors';
import { isValidShape, makeFeatureShape, meshShape, meshTolerances, shapeBounds, type Kernel } from '@/features/cad/engine/geometry';
import type { BuiltEvent, FeatureResult } from '@/features/cad/engine/protocol';
import { formatMm } from '@/features/cad/types/units';

interface CacheEntry {
  /** Own key plus the keys of every input, all the way down. */
  fullKey: string;
  shape: Shape3D;
}

/** Turn a raw kernel failure into advice that fits the operation. */
function adviseFor(feature: Feature, err: KernelError): KernelError {
  if (err.code === 'OPERATION_FAILED') return err;
  if (feature.type === 'boolean' && feature.params.op === 'intersect' && /Bnd_Box is void/.test(err.message)) {
    return { code: 'OPERATION_FAILED', message: 'These solids do not overlap, so Intersect has nothing to keep.' };
  }
  if (feature.type === 'shell') {
    return {
      code: err.code,
      message: `OpenCASCADE could not hollow this solid with a ${formatMm(feature.params.thickness)} wall. Try a thinner wall, and hollow simple solids before cutting openings into them.`,
    };
  }
  return err;
}

function emptyResultMessage(feature: Feature): string {
  if (feature.type === 'boolean' && feature.params.op === 'cut') return 'Nothing is left: the tools cover the whole target.';
  if (feature.type === 'boolean' && feature.params.op === 'intersect') return 'These solids do not overlap, so Intersect has nothing to keep.';
  return 'The solid has no volume.';
}

export class Evaluator {
  private readonly cache = new Map<string, CacheEntry>();

  constructor(private readonly kernel: Kernel) {}

  /** How many solids are held. */
  get size(): number {
    return this.cache.size;
  }

  build(features: readonly Feature[]): Omit<BuiltEvent, 'type' | 'requestId' | 'ms'> {
    const results: FeatureResult[] = [];
    const unchanged: string[] = [];
    const removed: string[] = [];

    const present = new Set(features.map((f) => f.id));
    for (const [id, entry] of this.cache) {
      if (present.has(id)) continue;
      entry.shape.delete();
      this.cache.delete(id);
      removed.push(id);
    }

    const names = new Map(features.map((f) => [f.id, f.name]));
    const fullKeys = new Map<string, string>();
    const failed = new Set<string>();

    for (const feature of features) {
      const key = featureKey(feature);
      const inputs = featureInputs(feature);
      const fullKey = inputs.length === 0 ? key : `${key}<${inputs.map((id) => fullKeys.get(id) ?? '?').join(',')}>`;
      fullKeys.set(feature.id, fullKey);

      const brokenInput = inputs.find((id) => failed.has(id) || !this.cache.has(id));
      if (brokenInput !== undefined) {
        failed.add(feature.id);
        const name = names.get(brokenInput);
        results.push({
          id: feature.id,
          key,
          state: 'error',
          code: 'INPUT_FAILED',
          message: name ? `Needs ${name}, which could not be built.` : 'Needs a solid that is not in the model.',
        });
        continue;
      }

      const cached = this.cache.get(feature.id);
      if (cached && cached.fullKey === fullKey) {
        unchanged.push(feature.id);
        continue;
      }
      const result = this.buildOne(feature, key, fullKey);
      if (result.state === 'error') failed.add(feature.id);
      results.push(result);
    }
    return { results, unchanged, removed };
  }

  private buildOne(input: Feature, key: string, fullKey: string): FeatureResult {
    // Checked again here: the worker never trusts what it is sent.
    const parsed = FeatureSchema.safeParse(input);
    if (!parsed.success) {
      return { id: input.id, key, state: 'error', code: 'INVALID_PARAMS', message: 'This feature has values outside the allowed range.' };
    }
    const feature = parsed.data;

    let shape: Shape3D | null = null;
    const fail = (code: 'INVALID_SHAPE' | 'OPERATION_FAILED', message: string): FeatureResult => {
      shape?.delete();
      return { id: feature.id, key, state: 'error', code, message };
    };
    try {
      shape = makeFeatureShape(this.kernel, feature, (id) => {
        const entry = this.cache.get(id);
        if (!entry) throw new Error(`Input ${id} is missing.`);
        return entry.shape;
      });
      if (!isValidShape(this.kernel, shape)) return fail('INVALID_SHAPE', 'OpenCASCADE built a shape that is not a valid solid.');
      const r = this.kernel.replicad;
      const volumeMm3 = r.measureVolume(shape);
      const areaMm2 = r.measureArea(shape);
      // An empty Cut or Intersect is a modelling problem (OCCT sometimes throws for it instead), not broken geometry.
      if (!(volumeMm3 > 0)) return fail(feature.type === 'boolean' ? 'OPERATION_FAILED' : 'INVALID_SHAPE', emptyResultMessage(feature));
      if (feature.type === 'shell') {
        const before = r.measureVolume(this.cache.get(feature.params.target)!.shape);
        if (!(volumeMm3 < before)) return fail('INVALID_SHAPE', 'Hollowing did not remove any material from this solid.');
      }
      const bounds = shapeBounds(shape);
      const mesh = meshShape(shape, meshTolerances(bounds));

      this.cache.get(feature.id)?.shape.delete();
      this.cache.set(feature.id, { fullKey, shape });
      return { id: feature.id, key, state: 'ok', mesh, volumeMm3, areaMm2, bounds };
    } catch (e) {
      // A shape is cached only after every step above succeeds, so here it is never the cached one.
      try {
        shape?.delete();
      } catch {
        // Already released by the kernel.
      }
      const err = adviseFor(feature, describeKernelError(e, this.kernel.oc));
      return { id: feature.id, key, state: 'error', code: err.code, message: err.message };
    }
  }

  /** Free every solid. */
  dispose(): void {
    for (const entry of this.cache.values()) entry.shape.delete();
    this.cache.clear();
  }
}
