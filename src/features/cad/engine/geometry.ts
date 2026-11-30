/**
 * Building, checking, measuring and meshing solids with Replicad and
 * OpenCASCADE. Runs inside the geometry worker, and in Node for tests;
 * nothing here touches the DOM or React.
 *
 * Ownership: the evaluator owns every input solid. Booleans, Shell, Fillet
 * and Chamfer leave their inputs alone, but Replicad's translate and rotate free the shape
 * they are called on, so Move always works on a clone.
 */
import type * as Replicad from 'replicad';
import type { AnyShape, Edge, Face, Shape3D } from 'replicad';
import type { OpenCascadeInstance } from 'replicad-opencascadejs';

import { EDGE_RULE_WORDS, type BooleanParams, type EdgeRule, type ExtrudeParams, type Feature, type OpenSide, type RevolveParams, type ShellParams, type SketchParams, type TransformParams } from '@/features/cad/documents/features';
import { chamberBoxes, type ChamberParams } from '@/features/cad/documents/chamber';
import { arrangeChambers, storeBoxes, storeChamber, type StoreParams } from '@/features/cad/documents/store';
import { PLANE_AXES, planeOrigin, polygonCorners, revolveProblem } from '@/features/cad/documents/sketch';
import { OperationError } from '@/features/cad/engine/errors';
import type { Bounds, MeshPayload } from '@/features/cad/engine/protocol';

export interface Kernel {
  replicad: typeof Replicad;
  oc: OpenCascadeInstance;
}

/** Looks up an input solid by feature id. The evaluator only calls an operation once all its inputs exist. */
export type InputShape = (id: string) => Shape3D;

/** What an operation can ask about its inputs: their solids, and their definitions (a sketch's profile). */
export interface Inputs {
  solid: InputShape;
  feature: (id: string) => Feature;
}

const NO_INPUTS: Inputs = { solid: noInputs, feature: noInputs };

/**
 * The exact shape for a feature: a solid, or a face for a sketch. The
 * caller owns the result and must delete() it; inputs are never changed.
 */
export function makeFeatureShape(kernel: Kernel, feature: Feature, inputs: Inputs = NO_INPUTS): AnyShape {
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
    case 'sketch':
      return sketchFace(kernel, feature.params);
    case 'extrude':
      return extrudeShape(kernel, sketchParamsOf(inputs.feature(feature.params.target)), feature.params);
    case 'revolve':
      return revolveShape(kernel, sketchParamsOf(inputs.feature(feature.params.target)), feature.params);
    case 'boolean':
      return booleanShape(feature.params, inputs.solid);
    case 'shell':
      return shellShape(kernel, inputs.solid(feature.params.target), feature.params);
    case 'fillet':
    case 'chamfer': {
      const p = feature.params;
      const target = inputs.feature(p.target);
      const size = feature.type === 'fillet' ? feature.params.radius : feature.params.distance;
      return roundEdges(kernel, inputs.solid(p.target), feature.type, size, p.edges, target.name);
    }
    case 'transform':
      return transformShape(inputs.solid(feature.params.target), feature.params);
    case 'chamber':
      return chamberShape(kernel, feature.params);
    case 'store':
      return storeShape(kernel, feature.params);
  }
}

/**
 * A cold store as one shape: the building's walls and roof (open to the
 * ground, with the main door cut through the front wall), and every
 * chamber's panels, turned so its door faces the passage and moved to where
 * lib/coldStore's arrangement stands it. A compound: the parts stay
 * separate solids, and its volume is the sum of their panels.
 */
export function storeShape(kernel: Kernel, p: StoreParams): Shape3D {
  const r = kernel.replicad;
  const { outer, inner, door } = storeBoxes(p);
  const parts: Shape3D[] = [];
  const shell = r.makeBox(outer.min, outer.max);
  const room = r.makeBox(inner.min, inner.max);
  const opening = r.makeBox(door.min, door.max);
  let walls: Shape3D | null = null;
  try {
    walls = shell.cut(room);
    parts.push(walls.cut(opening));
    const local = storeChamber(p);
    for (const pl of arrangeChambers(p).placements) {
      // translate and rotate free the shape they are called on, so each step takes the last one's result.
      let c = chamberShape(kernel, local);
      if (pl.turn !== 0) c = c.rotate(pl.turn, [0, 0, 0], [0, 0, 1]);
      parts.push(c.translate(pl.offset[0], pl.offset[1], pl.offset[2]));
    }
    const store = r.makeCompound(parts);
    if (!r.isShape3D(store)) throw new OperationError('OpenCASCADE could not join the building and its chambers.');
    return store;
  } finally {
    for (const s of [shell, room, opening, walls, ...parts]) s?.delete();
  }
}

/**
 * A chamber's insulated panels as one solid: its outline less the room
 * inside, less the door opening through the front wall. The bins and
 * cooling units inside are drawn from the layout, not built here.
 */
export function chamberShape(kernel: Kernel, p: ChamberParams): Shape3D {
  const r = kernel.replicad;
  const { outer, inner, door } = chamberBoxes(p);
  const shell = r.makeBox(outer.min, outer.max);
  const room = r.makeBox(inner.min, inner.max);
  const opening = r.makeBox(door.min, door.max);
  let walls: Shape3D | null = null;
  try {
    walls = shell.cut(room);
    return walls.cut(opening);
  } finally {
    for (const s of [shell, room, opening, walls]) s?.delete();
  }
}

function noInputs(): never {
  throw new Error('This feature has no inputs.');
}

function sketchParamsOf(feature: Feature): SketchParams {
  if (feature.type !== 'sketch') throw new OperationError(`${feature.name} is not a sketch.`);
  return feature.params;
}

/** The profile as a Replicad drawing in the plane's (u, v) coordinates. */
function profileDrawing(r: typeof Replicad, p: SketchParams): Replicad.Drawing {
  if (p.profile === 'rectangle') return r.drawRoundedRectangle(p.width, p.height, p.cornerRadius).translate(p.u + p.width / 2, p.v + p.height / 2);
  if (p.profile === 'circle') return r.drawCircle(p.radius).translate(p.u, p.v);
  const [first, ...rest] = polygonCorners(p.points);
  let pen = r.draw(first);
  for (const corner of rest) pen = pen.lineTo(corner);
  return pen.close();
}

/**
 * The profile placed on its plane. `shift` moves it along the plane's
 * normal. The origin is passed as a point, not a number: Replicad reads a
 * number along the plane's normal, which for XZ points to −Y.
 */
function placedSketch(kernel: Kernel, p: SketchParams, shift = 0): Replicad.Sketch {
  const n = PLANE_AXES[p.plane].normal;
  const o = planeOrigin(p.plane, p.offset);
  const sketch = profileDrawing(kernel.replicad, p).sketchOnPlane(p.plane, [o[0] + n[0] * shift, o[1] + n[1] * shift, o[2] + n[2] * shift]);
  if (!(sketch instanceof kernel.replicad.Sketch)) throw new OperationError('This outline makes more than one closed shape. Draw one outline per sketch.');
  return sketch;
}

/** A sketch shown on its own: the face its outline encloses. */
export function sketchFace(kernel: Kernel, p: SketchParams): Face {
  const sketch = placedSketch(kernel, p);
  try {
    return sketch.face();
  } finally {
    sketch.delete();
  }
}

/** Push the profile along the plane's normal, its reverse, or both ways from the plane. Replicad frees the sketch. */
export function extrudeShape(kernel: Kernel, p: SketchParams, params: Pick<ExtrudeParams, 'distance' | 'direction'>): Shape3D {
  const n = PLANE_AXES[p.plane].normal;
  if (params.direction === 'reverse') return placedSketch(kernel, p).extrude(params.distance, { extrusionDirection: [-n[0], -n[1], -n[2]] });
  if (params.direction === 'both') return placedSketch(kernel, p, -params.distance / 2).extrude(params.distance);
  return placedSketch(kernel, p).extrude(params.distance);
}

/** Spin the profile about the plane's U or V line through the plane origin. Replicad frees the sketch. */
export function revolveShape(kernel: Kernel, p: SketchParams, params: Pick<RevolveParams, 'axis' | 'angle'>): Shape3D {
  const problem = revolveProblem(p, params.axis);
  if (problem) throw new OperationError(problem);
  const a = PLANE_AXES[p.plane];
  const direction = params.axis === 'u' ? a.uDir : a.vDir;
  const origin = planeOrigin(p.plane, p.offset);
  return placedSketch(kernel, p).revolve([direction[0], direction[1], direction[2]], { origin: [origin[0], origin[1], origin[2]], angle: params.angle });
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

/** Two lengths closer than this (in mm) are the same, for edge rules: far finer than any building part, far coarser than OCCT's own tolerance. */
const EDGE_TOLERANCE_MM = 1e-4;

/**
 * Seams: edges where a curved face meets itself, such as the line down a
 * cylinder's side. OCCT cannot round them, and they are not corners.
 */
function seamEdges(kernel: Kernel, shape: Shape3D): Edge[] {
  const seams: Edge[] = [];
  for (const face of shape.faces) {
    for (const edge of face.edges) {
      if (kernel.oc.BRep_Tool.IsClosed(edge.wrapped, face.wrapped)) seams.push(edge);
      else edge.delete();
    }
    face.delete();
  }
  return seams;
}

/** The test for "is this edge one the rule names?", measured on this solid. Call dispose() when done. */
export function edgeRule(kernel: Kernel, shape: Shape3D, rule: EdgeRule): { test: (edge: Edge) => boolean; dispose: () => void } {
  const seams = seamEdges(kernel, shape);
  const b = shapeBounds(shape);
  const same = (a: number, c: number) => Math.abs(a - c) < EDGE_TOLERANCE_MM;
  const test = (edge: Edge): boolean => {
    if (seams.some((seam) => seam.isSame(edge))) return false;
    if (rule === 'all') return true;
    const t = edge.tangentAt(0.5);
    const start = edge.startPoint;
    const mid = edge.pointAt(0.5);
    const end = edge.endPoint;
    try {
      const along = Math.abs(t.z) / (t.Length || 1);
      if (rule === 'vertical') return same(along, 1);
      // Horizontal: level all along (a circle round a cylinder counts; a sloping or curved-up edge does not).
      const level = same(along, 0) && same(start.z, mid.z) && same(end.z, mid.z);
      if (rule === 'horizontal') return level;
      return level && same(mid.z, rule === 'top' ? b.max[2] : b.min[2]);
    } finally {
      t.delete();
      start.delete();
      mid.delete();
      end.delete();
    }
  };
  return { test, dispose: () => seams.forEach((seam) => seam.delete()) };
}

/**
 * Fillet (round) or chamfer (bevel at 45°) the edges a rule names. The
 * edges are counted first, so "no such edges" gets its own message rather
 * than OpenCASCADE's. A size too big for the edges fails in OCCT, or gives
 * an invalid solid that the evaluator's checks refuse.
 */
export function roundEdges(kernel: Kernel, target: Shape3D, kind: 'fillet' | 'chamfer', size: number, rule: EdgeRule, targetName: string): Shape3D {
  const { test, dispose } = edgeRule(kernel, target, rule);
  try {
    let count = 0;
    for (const edge of target.edges) {
      if (test(edge)) count += 1;
      edge.delete();
    }
    if (count === 0) throw new OperationError(`${targetName} has no ${EDGE_RULE_WORDS[rule]} to ${kind === 'fillet' ? 'round' : 'chamfer'}.`);
    const pick = (edge: Edge) => (test(edge) ? size : null);
    return kind === 'fillet' ? target.fillet(pick) : target.chamfer(pick);
  } finally {
    dispose();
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
export function isValidShape(kernel: Kernel, shape: AnyShape): boolean {
  const analyzer = new kernel.oc.BRepCheck_Analyzer(shape.wrapped, true, false, false);
  try {
    return analyzer.IsValid();
  } finally {
    analyzer.delete();
  }
}

export function shapeBounds(shape: AnyShape): Bounds {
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
export function meshShape(shape: Shape3D | Face, options: { tolerance: number; angularTolerance: number }): MeshPayload {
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
