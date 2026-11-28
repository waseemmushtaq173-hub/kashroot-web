/**
 * The feature evaluator: turns the model's features into solids, rebuilding
 * only what changed.
 *
 * It keeps the last good solid of each feature. When a rebuild fails, that
 * solid stays (and the workspace keeps showing it) while the feature reports
 * the error. Every OpenCASCADE object it drops is deleted, because the
 * kernel's memory is not garbage-collected.
 */
import type { Shape3D } from 'replicad';

import { FeatureSchema, featureKey, type Feature } from '@/features/cad/documents/features';
import { describeKernelError } from '@/features/cad/engine/errors';
import { isValidShape, makeFeatureShape, meshShape, meshTolerances, shapeBounds, type Kernel } from '@/features/cad/engine/geometry';
import type { BuiltEvent, FeatureResult } from '@/features/cad/engine/protocol';

interface CacheEntry {
  key: string;
  shape: Shape3D;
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

    for (const feature of features) {
      const key = featureKey(feature);
      const cached = this.cache.get(feature.id);
      if (cached && cached.key === key) {
        unchanged.push(feature.id);
        continue;
      }
      results.push(this.buildOne(feature, key));
    }
    return { results, unchanged, removed };
  }

  private buildOne(input: Feature, key: string): FeatureResult {
    // Checked again here: the worker never trusts what it is sent.
    const parsed = FeatureSchema.safeParse(input);
    if (!parsed.success) {
      return { id: input.id, key, state: 'error', code: 'INVALID_PARAMS', message: 'This feature has values outside the allowed range.' };
    }
    const feature = parsed.data;

    let shape: Shape3D | null = null;
    try {
      shape = makeFeatureShape(this.kernel, feature);
      if (!isValidShape(this.kernel, shape)) {
        shape.delete();
        return { id: feature.id, key, state: 'error', code: 'INVALID_SHAPE', message: 'OpenCASCADE built a shape that is not a valid solid.' };
      }
      const r = this.kernel.replicad;
      const volumeMm3 = r.measureVolume(shape);
      const areaMm2 = r.measureArea(shape);
      if (!(volumeMm3 > 0)) {
        shape.delete();
        return { id: feature.id, key, state: 'error', code: 'INVALID_SHAPE', message: 'The solid has no volume.' };
      }
      const bounds = shapeBounds(shape);
      const mesh = meshShape(shape, meshTolerances(bounds));

      this.cache.get(feature.id)?.shape.delete();
      this.cache.set(feature.id, { key, shape });
      return { id: feature.id, key, state: 'ok', mesh, volumeMm3, areaMm2, bounds };
    } catch (e) {
      // A shape is cached only after every step above succeeds, so here it is never the cached one.
      try {
        shape?.delete();
      } catch {
        // Already released by the kernel.
      }
      const err = describeKernelError(e, this.kernel.oc);
      return { id: feature.id, key, state: 'error', code: err.code, message: err.message };
    }
  }

  /** Free every solid. */
  dispose(): void {
    for (const entry of this.cache.values()) entry.shape.delete();
    this.cache.clear();
  }
}
