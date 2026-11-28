import type { WorkerLike } from '@/features/cad/engine/KernelClient';

/**
 * Start the geometry worker. The new Worker(new URL(…, import.meta.url))
 * form must stay literal: it is what tells Turbopack to bundle the worker.
 */
export function createGeometryWorker(): WorkerLike {
  return new Worker(new URL('../workers/geometry.worker.ts', import.meta.url), { type: 'module', name: 'kashroot-geometry' }) as WorkerLike;
}
