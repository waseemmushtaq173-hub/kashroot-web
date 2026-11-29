/**
 * Sketch geometry that does not need the kernel: plane conventions, profile
 * extents, checks on a profile, and switching between profile kinds.
 *
 * A sketch lies on one of the datum planes, moved along the plane's normal
 * axis by `offset`. Inside it, (u, v) are the plane's own axes, the same as
 * Replicad's named planes:
 *
 *   XY (floor): u = X, v = Y, extrudes along +Z, offset is a Z position
 *   XZ (front): u = X, v = Z, extrudes along −Y, offset is a Y position
 *   YZ (side):  u = Y, v = Z, extrudes along +X, offset is an X position
 *
 * Only types are imported from features.ts, which imports this file.
 */
import type { ExtrudeDirection, RevolveAxis, SketchParams, SketchPlane, SketchProfile } from '@/features/cad/documents/features';
import type { Vec3 } from '@/features/cad/utils/camera';

export interface PlaneAxes {
  u: 'X' | 'Y';
  v: 'Y' | 'Z';
  /** The world axis the plane's offset moves along. */
  normalAxis: 'X' | 'Y' | 'Z';
  normal: Vec3;
  uDir: Vec3;
  vDir: Vec3;
}

export const PLANE_AXES: Record<SketchPlane, PlaneAxes> = {
  XY: { u: 'X', v: 'Y', normalAxis: 'Z', normal: [0, 0, 1], uDir: [1, 0, 0], vDir: [0, 1, 0] },
  XZ: { u: 'X', v: 'Z', normalAxis: 'Y', normal: [0, -1, 0], uDir: [1, 0, 0], vDir: [0, 0, 1] },
  YZ: { u: 'Y', v: 'Z', normalAxis: 'X', normal: [1, 0, 0], uDir: [0, 1, 0], vDir: [0, 0, 1] },
};

export const PLANE_LABELS: Record<SketchPlane, string> = {
  XY: 'XY plane (floor)',
  XZ: 'XZ plane (front)',
  YZ: 'YZ plane (side)',
};

/** The plane's origin in the world: `offset` along its normal axis, as a plain world coordinate. */
export function planeOrigin(plane: SketchPlane, offset: number): Vec3 {
  if (plane === 'XY') return [0, 0, offset];
  if (plane === 'XZ') return [0, offset, 0];
  return [offset, 0, 0];
}

function signedAxis(v: Vec3): string {
  const names = ['X', 'Y', 'Z'];
  const i = v.findIndex((c) => Math.abs(c) > 0.5);
  return `${v[i] > 0 ? '+' : '−'}${names[i]}`;
}

/** "Along +Z", "Along −Y", "Both ways, centred on the sketch". */
export function directionLabel(plane: SketchPlane, direction: ExtrudeDirection): string {
  const n = PLANE_AXES[plane].normal;
  if (direction === 'both') return 'Both ways, centred on the sketch';
  return `Along ${signedAxis(direction === 'normal' ? n : [-n[0], -n[1], -n[2]])}`;
}

/** "About the Z axis (V)". */
export function axisLabel(plane: SketchPlane, axis: RevolveAxis): string {
  const a = PLANE_AXES[plane];
  return `About the ${axis === 'u' ? a.u : a.v} axis (${axis.toUpperCase()})`;
}

export function polygonCorners(flat: readonly number[]): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) out.push([flat[i], flat[i + 1]]);
  return out;
}

export interface Extents {
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
}

export function profileExtents(p: SketchParams): Extents {
  if (p.profile === 'rectangle') return { uMin: p.u, uMax: p.u + p.width, vMin: p.v, vMax: p.v + p.height };
  if (p.profile === 'circle') return { uMin: p.u - p.radius, uMax: p.u + p.radius, vMin: p.v - p.radius, vMax: p.v + p.radius };
  const corners = polygonCorners(p.points);
  return {
    uMin: Math.min(...corners.map((c) => c[0])),
    uMax: Math.max(...corners.map((c) => c[0])),
    vMin: Math.min(...corners.map((c) => c[1])),
    vMax: Math.max(...corners.map((c) => c[1])),
  };
}

/** Twice the signed area of a polygon (shoelace). */
function doubleArea(corners: readonly [number, number][]): number {
  let sum = 0;
  for (let i = 0; i < corners.length; i++) {
    const [x1, y1] = corners[i];
    const [x2, y2] = corners[(i + 1) % corners.length];
    sum += x1 * y2 - x2 * y1;
  }
  return sum;
}

function cross(o: [number, number], a: [number, number], b: [number, number]): number {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

/** Do segments p1–p2 and q1–q2 cross or touch? */
function segmentsMeet(p1: [number, number], p2: [number, number], q1: [number, number], q2: [number, number]): boolean {
  const d1 = cross(q1, q2, p1);
  const d2 = cross(q1, q2, p2);
  const d3 = cross(p1, p2, q1);
  const d4 = cross(p1, p2, q2);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  const onSegment = (a: [number, number], b: [number, number], c: [number, number]) =>
    Math.min(a[0], b[0]) <= c[0] && c[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= c[1] && c[1] <= Math.max(a[1], b[1]);
  return (d1 === 0 && onSegment(q1, q2, p1)) || (d2 === 0 && onSegment(q1, q2, p2)) || (d3 === 0 && onSegment(p1, p2, q1)) || (d4 === 0 && onSegment(p1, p2, q2));
}

/** Why a profile cannot make a face, in words; null when it can. The schema has already checked ranges. */
export function sketchProblem(p: SketchParams): string | null {
  if (p.profile === 'rectangle') {
    const most = Math.min(p.width, p.height) / 2;
    return p.cornerRadius < most ? null : `The corner radius must be less than half the shorter side (under ${Math.round(most * 1000) / 1000} mm).`;
  }
  if (p.profile === 'circle') return null;
  if (p.points.length % 2 !== 0) return 'Every polygon corner needs both a U and a V value.';
  const corners = polygonCorners(p.points);
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % corners.length];
    if (a[0] === b[0] && a[1] === b[1]) return `Corners ${i + 1} and ${((i + 1) % corners.length) + 1} are at the same place.`;
  }
  const n = corners.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      // Neighbouring edges share a corner; that is not a crossing.
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      if (segmentsMeet(corners[i], corners[(i + 1) % n], corners[j], corners[(j + 1) % n])) {
        return `The polygon's edges cross (edge ${i + 1} meets edge ${j + 1}). Reorder the corners to go round the outline once.`;
      }
    }
  }
  if (doubleArea(corners) === 0) return 'The polygon has no area: its corners lie on one line.';
  return null;
}

/**
 * Why a profile cannot be revolved about an axis; null when it can. The
 * axis is the plane's U line (v = 0) or V line (u = 0); the whole outline
 * must lie on one side of it, touching at most.
 */
export function revolveProblem(p: SketchParams, axis: RevolveAxis): string | null {
  const e = profileExtents(p);
  const [lo, hi, line] = axis === 'v' ? [e.uMin, e.uMax, 'U = 0'] : [e.vMin, e.vMax, 'V = 0'];
  return lo < 0 && hi > 0 ? `Revolve needs the whole outline on one side of the axis, but it crosses the axis line (${line}). Move the sketch or pick the other axis.` : null;
}

/** Change a sketch's profile kind, keeping its plane and, as closely as it can, its size and place. */
export function convertProfile(p: SketchParams, profile: SketchProfile): SketchParams {
  if (p.profile === profile) return p;
  const base = { plane: p.plane, offset: p.offset };
  const e = profileExtents(p);
  const w = e.uMax - e.uMin;
  const h = e.vMax - e.vMin;
  if (profile === 'rectangle') return { ...base, profile, u: e.uMin, v: e.vMin, width: w, height: h, cornerRadius: 0 };
  if (profile === 'circle') return { ...base, profile, u: e.uMin + w / 2, v: e.vMin + h / 2, radius: Math.min(w, h) / 2 };
  return { ...base, profile, points: [e.uMin, e.vMin, e.uMax, e.vMin, e.uMax, e.vMax, e.uMin, e.vMax] };
}
