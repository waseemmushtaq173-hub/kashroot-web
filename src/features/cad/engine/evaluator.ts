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
import type { AnyShape, Face, Shape3D } from 'replicad';

import { FeatureSchema, featureKey, type Feature } from '@/features/cad/documents/features';
import { featureInputs } from '@/features/cad/documents/graph';
import { OperationError, describeKernelError, type KernelError } from '@/features/cad/engine/errors';
import { isValidShape, makeFeatureShape, meshShape, meshTolerances, shapeBounds, type Kernel } from '@/features/cad/engine/geometry';
import type { Bounds, BuiltEvent, Contact, ExportOutcome, FeatureResult, MeasureOutcome } from '@/features/cad/engine/protocol';
import type { Vec3 } from '@/features/cad/utils/camera';
import { formatMm } from '@/features/cad/types/units';

interface CacheEntry {
  /** The feature's own key, as reported in its result. */
  key: string;
  /** Own key plus the keys of every input, all the way down. */
  fullKey: string;
  /** A solid, or a face for a sketch. */
  shape: AnyShape;
}

/** Turn a raw kernel failure into advice that fits the operation. */
/** Why a fillet or chamfer failed, in words: almost always, the size is too big for the edges. */
function tooBigMessage(feature: Extract<Feature, { type: 'fillet' | 'chamfer' }>): string {
  return feature.type === 'fillet'
    ? `A ${formatMm(feature.params.radius)} fillet is too big for these edges: the rounded faces would overlap or run off the solid. Try a smaller radius, or fewer edges.`
    : `A ${formatMm(feature.params.distance)} chamfer is too big for these edges: the bevels would overlap or run off the solid. Try a smaller distance, or fewer edges.`;
}

function adviseFor(feature: Feature, err: KernelError): KernelError {
  if (err.code === 'OPERATION_FAILED') return err;
  if (feature.type === 'fillet' || feature.type === 'chamfer') return { code: 'OPERATION_FAILED', message: tooBigMessage(feature) };
  if (feature.type === 'boolean' && feature.params.op === 'intersect' && /Bnd_Box is void/.test(err.message)) {
    return { code: 'OPERATION_FAILED', message: 'These solids do not overlap, so Intersect has nothing to keep.' };
  }
  if (feature.type === 'shell') {
    return {
      // Like fillet and chamfer: the operation could not be done on this solid, said in words.
      code: 'OPERATION_FAILED',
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

/** Closer than this (mm), two bodies touch: OpenCASCADE's distance between touching faces is 0 up to rounding. */
const CONTACT_TOLERANCE_MM = 1e-6;
/** Less shared volume than this (mm³) is rounding noise between faces that only touch. */
const OVERLAP_TOLERANCE_MM3 = 1e-3;

function pointOf(p: { X(): number; Y(): number; Z(): number; delete(): void }): Vec3 {
  try {
    return [p.X(), p.Y(), p.Z()];
  } finally {
    p.delete();
  }
}

/** Volume two solids share. OCCT can throw instead of returning nothing when they only touch; that is none. */
function sharedVolume(kernel: Kernel, a: Shape3D, b: Shape3D): number {
  let common: AnyShape | null = null;
  try {
    common = a.intersect(b);
    return kernel.replicad.isShape3D(common) ? kernel.replicad.measureVolume(common) : 0;
  } catch {
    return 0;
  } finally {
    common?.delete();
  }
}

/** Whether `inner` lies inside `outer`, give or take 1 µm per metre of size. */
function within(inner: Bounds, outer: Bounds): boolean {
  const slack = 1e-6 * Math.max(1, ...outer.max.map((v, i) => v - outer.min[i])) + 1e-6;
  return inner.min.every((v, i) => v >= outer.min[i] - slack) && inner.max.every((v, i) => v <= outer.max[i] + slack);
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
    const byId = new Map(features.map((f) => [f.id, f]));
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
      const result = this.buildOne(feature, key, fullKey, byId);
      if (result.state === 'error') failed.add(feature.id);
      results.push(result);
    }
    return { results, unchanged, removed };
  }

  private buildOne(input: Feature, key: string, fullKey: string, byId: ReadonlyMap<string, Feature>): FeatureResult {
    // Checked again here: the worker never trusts what it is sent.
    const parsed = FeatureSchema.safeParse(input);
    if (!parsed.success) {
      return { id: input.id, key, state: 'error', code: 'INVALID_PARAMS', message: 'This feature has values outside the allowed range.' };
    }
    const feature = parsed.data;

    let shape: AnyShape | null = null;
    const fail = (code: 'INVALID_SHAPE' | 'OPERATION_FAILED', message: string): FeatureResult => {
      shape?.delete();
      return { id: feature.id, key, state: 'error', code, message };
    };
    try {
      shape = makeFeatureShape(this.kernel, feature, {
        solid: (id) => this.solid(id),
        feature: (id) => {
          const f = byId.get(id);
          if (!f) throw new Error(`Input ${id} is missing.`);
          return f;
        },
      });
      const r = this.kernel.replicad;
      if (feature.type === 'sketch') {
        // A sketch is a face: it has an area, not a volume.
        const face = shape as Face;
        if (!isValidShape(this.kernel, face)) return fail('INVALID_SHAPE', 'OpenCASCADE could not make a face from this outline.');
        const areaMm2 = r.measureArea(face);
        if (!(areaMm2 > 0)) return fail('INVALID_SHAPE', 'This sketch has no area.');
        const bounds = shapeBounds(face);
        const mesh = meshShape(face, meshTolerances(bounds));
        this.cache.get(feature.id)?.shape.delete();
        this.cache.set(feature.id, { key, fullKey, shape: face });
        return { id: feature.id, key, state: 'ok', mesh, volumeMm3: 0, areaMm2, bounds };
      }
      const solid = shape as Shape3D;
      if (!r.isShape3D(solid)) return fail('INVALID_SHAPE', 'OpenCASCADE did not build a solid here.');
      const rounding = feature.type === 'fillet' || feature.type === 'chamfer' ? feature : null;
      // OCCT sometimes returns a broken solid for a fillet too big for its edges, instead of failing.
      if (!isValidShape(this.kernel, solid)) return rounding ? fail('OPERATION_FAILED', tooBigMessage(rounding)) : fail('INVALID_SHAPE', 'OpenCASCADE built a shape that is not a valid solid.');
      const volumeMm3 = r.measureVolume(solid);
      const areaMm2 = r.measureArea(solid);
      // An empty Cut or Intersect is a modelling problem (OCCT sometimes throws for it instead), not broken geometry.
      if (!(volumeMm3 > 0)) return fail(feature.type === 'boolean' ? 'OPERATION_FAILED' : 'INVALID_SHAPE', emptyResultMessage(feature));
      if (feature.type === 'shell') {
        const before = r.measureVolume(this.solid(feature.params.target));
        if (!(volumeMm3 < before)) return fail('INVALID_SHAPE', 'Hollowing did not remove any material from this solid.');
      }
      const bounds = shapeBounds(solid);
      // Rounding and bevelling edges only ever trims or fills corners: the solid never grows.
      if (rounding && !within(bounds, shapeBounds(this.solid(rounding.params.target)))) return fail('OPERATION_FAILED', tooBigMessage(rounding));
      const mesh = meshShape(solid, meshTolerances(bounds));

      this.cache.get(feature.id)?.shape.delete();
      this.cache.set(feature.id, { key, fullKey, shape: solid });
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

  /**
   * The shortest distance between two built bodies (BRepExtrema_DistShapeShape)
   * and how they sit. At zero distance, the volume the two solids share
   * (BRepAlgoAPI_Common) tells touching from overlapping from inside.
   */
  measure(a: string, b: string): MeasureOutcome {
    if (a === b) return { ok: false, a, b, message: 'Pick two different bodies.' };
    const ea = this.cache.get(a);
    const eb = this.cache.get(b);
    if (!ea || !eb) return { ok: false, a, b, message: 'Both need to be built before they can be measured.' };
    const oc = this.kernel.oc;
    const tool = new oc.BRepExtrema_DistShapeShape();
    try {
      tool.LoadS1(ea.shape.wrapped);
      tool.LoadS2(eb.shape.wrapped);
      tool.Perform();
      if (!tool.IsDone() || tool.NbSolution() < 1) return { ok: false, a, b, message: 'OpenCASCADE could not measure between these two.' };
      const distanceMm = tool.Value();
      const pointA = pointOf(tool.PointOnShape1(1));
      const pointB = pointOf(tool.PointOnShape2(1));
      const r = this.kernel.replicad;
      const solids = r.isShape3D(ea.shape) && r.isShape3D(eb.shape) ? ([ea.shape, eb.shape] as const) : null;
      let contact: Contact = distanceMm > CONTACT_TOLERANCE_MM ? 'apart' : 'touching';
      let overlapMm3: number | null = solids ? 0 : null;
      let inner: 'a' | 'b' | null = null;
      if (solids && contact === 'touching') {
        overlapMm3 = sharedVolume(this.kernel, solids[0], solids[1]);
        if (overlapMm3 > OVERLAP_TOLERANCE_MM3) {
          const va = r.measureVolume(solids[0]);
          const vb = r.measureVolume(solids[1]);
          const smaller = Math.min(va, vb);
          // All of the smaller solid is shared: it is inside the other.
          if (overlapMm3 >= smaller * (1 - 1e-6)) {
            contact = 'inside';
            inner = va <= vb ? 'a' : 'b';
          } else contact = 'overlapping';
        } else overlapMm3 = 0;
      }
      return { ok: true, a, b, keyA: ea.key, keyB: eb.key, distanceMm: contact === 'apart' ? distanceMm : 0, pointA, pointB, contact, overlapMm3, inner };
    } catch (e) {
      return { ok: false, a, b, message: describeKernelError(e, oc).message };
    } finally {
      tool.delete();
    }
  }

  /**
   * The named bodies as one STEP file (AP214, millimetres): their exact
   * shapes as built, each named, written by OpenCASCADE's STEP writer. A
   * body not built is left out and named in the message if none is left.
   */
  async exportStep(bodies: { id: string; name: string }[]): Promise<ExportOutcome> {
    const parts = bodies.flatMap((b) => {
      const entry = this.cache.get(b.id);
      return entry ? [{ shape: entry.shape, name: b.name }] : [];
    });
    if (parts.length === 0) return { ok: false, message: 'Nothing is built to export yet.' };
    try {
      const blob = this.kernel.replicad.exportSTEP(parts, { unit: 'MM' });
      return { ok: true, bytes: await blob.arrayBuffer(), bodies: parts.length };
    } catch (e) {
      return { ok: false, message: `OpenCASCADE could not write the STEP file. ${describeKernelError(e, this.kernel.oc).message}` };
    }
  }

  /** A cached input that must be a solid. The graph rules make this hold; the check guards the kernel. */
  private solid(id: string): Shape3D {
    const entry = this.cache.get(id);
    if (!entry) throw new Error(`Input ${id} is missing.`);
    if (!this.kernel.replicad.isShape3D(entry.shape)) throw new OperationError('This operation needs a solid, not a sketch.');
    return entry.shape;
  }

  /** Free every solid. */
  dispose(): void {
    for (const entry of this.cache.values()) entry.shape.delete();
    this.cache.clear();
  }
}
