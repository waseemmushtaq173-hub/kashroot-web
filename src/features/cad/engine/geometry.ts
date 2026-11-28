/**
 * Building, checking, measuring and meshing solids with Replicad and
 * OpenCASCADE. Runs inside the geometry worker, and in Node for tests;
 * nothing here touches the DOM or React.
 */
import type * as Replicad from 'replicad';
import type { Shape3D } from 'replicad';
import type { OpenCascadeInstance } from 'replicad-opencascadejs';

import type { Feature } from '@/features/cad/documents/features';
import type { Bounds, MeshPayload } from '@/features/cad/engine/protocol';

export interface Kernel {
  replicad: typeof Replicad;
  oc: OpenCascadeInstance;
}

/** The exact solid for a feature. The caller owns it and must delete() it. */
export function makeFeatureShape(kernel: Kernel, feature: Feature): Shape3D {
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
  }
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
