/**
 * Messages between the workspace (main thread) and the geometry worker.
 *
 * The worker owns every OpenCASCADE object. Only plain data crosses: feature
 * definitions one way, and per-feature results with triangle buffers the
 * other. Buffers are transferred, not copied.
 */
import type { Feature } from '@/features/cad/documents/features';
import type { Vec3 } from '@/features/cad/utils/camera';

/** Size of replicad_single.wasm in replicad-opencascadejs 1.2.1, for download progress. A test checks it against the installed file. */
export const WASM_BYTES = 22_942_327;

export type KernelErrorCode = 'INVALID_PARAMS' | 'KERNEL_EXCEPTION' | 'INVALID_SHAPE' | 'INPUT_FAILED' | 'OPERATION_FAILED' | 'UNKNOWN';

export interface MeshPayload {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** Triangle ranges per OpenCASCADE face, flattened: start, count, faceId, start, count, faceId, … */
  faceGroups: Int32Array;
  /** Edge polylines as line segments: x1 y1 z1 x2 y2 z2, … */
  edges: Float32Array;
}

export interface Bounds {
  min: Vec3;
  max: Vec3;
}

export type FeatureResult =
  | { id: string; key: string; state: 'ok'; mesh: MeshPayload; volumeMm3: number; areaMm2: number; bounds: Bounds }
  | { id: string; key: string; state: 'error'; code: KernelErrorCode; message: string };

export interface BuildRequest {
  type: 'build';
  requestId: number;
  features: Feature[];
}

/** The shortest distance between two built bodies (solids or sketches), on their exact shapes. */
export interface MeasureRequest {
  type: 'measure';
  requestId: number;
  a: string;
  b: string;
}

/** Write the named bodies as one STEP file: their exact OpenCASCADE shapes, in millimetres. */
export interface ExportStepRequest {
  type: 'export-step';
  requestId: number;
  bodies: { id: string; name: string }[];
}

export type KernelRequest = BuildRequest | MeasureRequest | ExportStepRequest;

export type ExportOutcome = { ok: true; bytes: ArrayBuffer; bodies: number } | { ok: false; message: string };

export interface ExportedEvent {
  type: 'exported';
  requestId: number;
  outcome: ExportOutcome;
  ms: number;
}

/**
 * How two bodies sit: apart (a clearance), touching (no gap, no shared
 * volume), overlapping (they share volume), or one wholly inside the other.
 */
export type Contact = 'apart' | 'touching' | 'overlapping' | 'inside';

export type MeasureOutcome =
  | {
      ok: true;
      a: string;
      b: string;
      /** The feature keys of the shapes measured, to match against what the workspace shows. */
      keyA: string;
      keyB: string;
      distanceMm: number;
      /** The closest points: on A, and on B. Equal when they touch. */
      pointA: Vec3;
      pointB: Vec3;
      contact: Contact;
      /** Volume the two solids share; null when either is a sketch. */
      overlapMm3: number | null;
      /** For "inside": which one is inside the other. */
      inner: 'a' | 'b' | null;
    }
  | { ok: false; a: string; b: string; message: string };

export interface MeasuredEvent {
  type: 'measured';
  requestId: number;
  outcome: MeasureOutcome;
  ms: number;
}

export interface BuiltEvent {
  type: 'built';
  requestId: number;
  /** Features rebuilt in this request, ok or failed. */
  results: FeatureResult[];
  /** Features whose shape was already up to date. */
  unchanged: string[];
  /** Features that are gone from the model; their shapes were freed. */
  removed: string[];
  ms: number;
}

export type KernelEvent =
  | { type: 'progress'; loaded: number; total: number }
  | { type: 'ready'; loadMs: number; wasmUrl: string | null }
  | { type: 'init-error'; message: string }
  | BuiltEvent
  | MeasuredEvent
  | ExportedEvent;

/** Every buffer in a set of results, for postMessage's transfer list. */
export function transferablesOf(results: readonly FeatureResult[]): ArrayBuffer[] {
  const out: ArrayBuffer[] = [];
  for (const r of results) {
    if (r.state !== 'ok') continue;
    const m = r.mesh;
    for (const a of [m.positions, m.normals, m.indices, m.faceGroups, m.edges]) out.push(a.buffer as ArrayBuffer);
  }
  return out;
}
