/**
 * Building, checking, measuring and meshing solids with Replicad and
 * OpenCASCADE. Runs inside the geometry worker, and in Node for tests;
 * nothing here touches the DOM or React.
 *
 * Ownership: the evaluator owns every input solid. Booleans and Shell leave
 * their inputs alone, but Replicad's translate and rotate free the shape
 * they are called on, so Move always works on a clone.
 */
import type * as Replicad from 'replicad';
import type { Shape3D } from 'replicad';
import type { OpenCascadeInstance } from 'replicad-opencascadejs';

import type { BooleanParams, Feature, OpenSide, ShellParams, TransformParams } from '@/features/cad/documents/features';
import { OperationError } from '@/features/cad/engine/errors';
import type { Bounds, MeshPayload } from '@/features/cad/engine/protocol';

export interface Kernel {
  replicad: typeof Replicad;
  oc: OpenCascadeInstance;
}

/** Looks up an input solid by feature id. The evaluator only calls an operation once all its inputs exist. */
export type InputShape = (id: string) => Shape3D;

/** The exact solid for a feature. The caller owns the result and must delete() it; inputs are never changed. */
export function makeFeatureShape(kernel: Kernel, feature: Feature, input: InputShape = noInputs): Shape3D {
  const r = kernel.replicad;
  switch (feature.type) {
    case 'box': {
      const p = feature.params;
      return r.makeBox([p.x, p.y, p.z], [p.x + p.length, p.y + p.width, p.z + p.height]);
    }
    case 'cylinder': {
      const p = feature.params;
      return r.makeCylinder(p.radius, p.height, [p.x, p.y, p.z], [0, 0, 1]);
    }
    case 'boolean':
      return booleanShape(feature.params, input);
    case 'shell':
      return shellShape(kernel, input(feature.params.target), feature.params);
    case 'transform':
      return transformShape(input(feature.params.target), feature.params);
  }
}

function noInputs(): Shape3D {
  throw new Error('This feature has no inputs.');
}

/** Target combined with each tool in turn. Intermediate solids are freed; the target and tools are not touched. */
export function booleanShape(params: BooleanParams, input: InputShape): Shape3D {
  const target = input(params.target);
  let acc: Shape3D = target;
  try {
    for (const id of params.tools) {
      const tool = input(id);
      const next = params.op === 'union' ? acc.fuse(tool) : params.op === 'cut' ? acc.cut(tool) : acc.intersect(tool);
      if (acc !== target) acc.delete();
      acc = next;
    }
  } catch (e) {
    if (acc !== target) acc.delete();
    throw e;
  }
  return acc;
}

/**
 * A solid shrunk inward by `thickness` on every face, with OCCT's offset
 * algorithm (BRepOffsetAPI_MakeOffsetShape, sharp corners kept).
 */
export function inwardOffset(kernel: Kernel, shape: Shape3D, thickness: number): Shape3D {
  const { oc, replicad } = kernel;
  const maker = new oc.BRepOffsetAPI_MakeOffsetShape();
  const range = new oc.Message_ProgressRange();
  try {
    maker.PerformByJoin(shape.wrapped, -thickness, 1e-3, oc.BRepOffset_Mode.BRepOffset_Skin, false, false, oc.GeomAbs_JoinType.GeomAbs_Intersection, false, range);
    if (!maker.IsDone()) throw new OperationError('OpenCASCADE could not offset this solid inward.');
    return replicad.cast(maker.Shape()) as Shape3D;
  } finally {
    maker.delete();
    range.delete();
  }
}

/** The plane and point that pick a solid's flat face on one side of its bounding box. */
export function sidePlane(side: Exclude<OpenSide, 'none'>, b: Bounds): { plane: 'XY' | 'XZ' | 'YZ'; origin: [number, number, number] } {
  switch (side) {
    case 'top':
      return { plane: 'XY', origin: [0, 0, b.max[2]] };
    case 'bottom':
      return { plane: 'XY', origin: [0, 0, b.min[2]] };
    case 'front':
      return { plane: 'XZ', origin: [0, b.min[1], 0] };
    case 'back':
      return { plane: 'XZ', origin: [0, b.max[1], 0] };
    case 'left':
      return { plane: 'YZ', origin: [b.min[0], 0, 0] };
    case 'right':
      return { plane: 'YZ', origin: [b.max[0], 0, 0] };
  }
}

/**
 * Hollow a solid, keeping its outer size. Closed (no open side): the solid
 * minus an inward offset of itself, which gives walls, floor and roof.
 * (OCCT's thick-solid algorithm with no face removed returns only the inner
 * solid, so it is not used for that case.) With an open side: OCCT's
 * thick-solid algorithm, removing the flat face on that side.
 */
export function shellShape(kernel: Kernel, target: Shape3D, params: Pick<ShellParams, 'thickness' | 'open'>): Shape3D {
  checkWallFits(shapeBounds(target), params.thickness, params.open);
  if (params.open === 'none') {
    const inner = inwardOffset(kernel, target, params.thickness);
    try {
      return target.cut(inner);
    } finally {
      inner.delete();
    }
  }
  const { plane, origin } = sidePlane(params.open, shapeBounds(target));
  const finder = new kernel.replicad.FaceFinder().inPlane(plane, origin);
  const faces = finder.find(target);
  const found = faces.length;
  for (const face of faces) face.delete();
  if (found === 0) throw new OperationError(`This solid has no flat face on its ${params.open} side to leave open.`);
  return target.shell({ filter: finder, thickness: params.thickness });
}

/**
 * A wall must leave room inside: across any direction with walls on both
 * sides, two walls must be thinner than the solid. Measured on the bounding
 * box, so this catches the plain mistakes early with a clear message; the
 * evaluator's after-checks catch the rest.
 */
export function checkWallFits(b: Bounds, thickness: number, open: OpenSide): void {
  const size = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
  const openAxis = open === 'left' || open === 'right' ? 0 : open === 'front' || open === 'back' ? 1 : open === 'top' || open === 'bottom' ? 2 : -1;
  // Along the open axis there is one wall, not two.
  const room = size.map((s, axis) => (axis === openAxis ? s : s / 2));
  const narrowest = Math.min(...room);
  if (thickness >= narrowest) {
    const fmt = (mm: number) => `${Math.round(mm * 1000) / 1000} mm`;
    throw new OperationError(`A ${fmt(thickness)} wall is too thick for this solid: it must be thinner than ${fmt(narrowest)} to leave room inside.`);
  }
}

/** Turn about a vertical line through the centre of the footprint, then move. Works on a clone. */
export function transformShape(target: Shape3D, params: Pick<TransformParams, 'dx' | 'dy' | 'dz' | 'rotateZ'>): Shape3D {
  let shape = target.clone();
  if (params.rotateZ !== 0) {
    const b = shapeBounds(target);
    shape = shape.rotate(params.rotateZ, [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, b.min[2]], [0, 0, 1]);
  }
  if (params.dx !== 0 || params.dy !== 0 || params.dz !== 0) shape = shape.translate(params.dx, params.dy, params.dz);
  return shape;
}

/** OpenCASCADE's own validity check (BRepCheck_Analyzer, with geometry checks). */
export function isValidShape(kernel: Kernel, shape: Shape3D): boolean {
  const analyzer = new kernel.oc.BRepCheck_Analyzer(shape.wrapped, true, false, false);
  try {
    return analyzer.IsValid();
  } finally {
    analyzer.delete();
  }
}

export function shapeBounds(shape: Shape3D): Bounds {
  const box = shape.boundingBox;
  try {
    const [min, max] = box.bounds;
    return { min: [min[0], min[1], min[2]], max: [max[0], max[1], max[2]] };
  } finally {
    box.delete();
  }
}

/**
 * Mesh tolerances that scale with the part: about 1/2000 of its diagonal
 * (0.01 mm to 100 mm), and curves split at least every 0.15 rad (≈ 8.6°).
 * A 1 km cylinder and a 10 mm pin both get a few hundred triangles, never
 * millions.
 */
export function meshTolerances(bounds: Bounds): { tolerance: number; angularTolerance: number } {
  const diagonal = Math.hypot(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]);
  return { tolerance: Math.min(Math.max(diagonal / 2000, 0.01), 100), angularTolerance: 0.15 };
}

/** Triangles, normals, face ranges and edge lines for display, as transferable typed arrays. */
export function meshShape(shape: Shape3D, options: { tolerance: number; angularTolerance: number }): MeshPayload {
  const faces = shape.mesh(options);
  const edges = shape.meshEdges(options);
  const faceGroups = new Int32Array(faces.faceGroups.length * 3);
  faces.faceGroups.forEach((g, i) => faceGroups.set([g.start, g.count, g.faceId], i * 3));
  return {
    positions: Float32Array.from(faces.vertices),
    normals: Float32Array.from(faces.normals),
    indices: Uint32Array.from(faces.triangles),
    faceGroups,
    edges: Float32Array.from(edges.lines),
  };
}
