/**
 * The workspace's handle on the geometry worker.
 *
 * - Sends the model's features; if a build is already running, only the
 *   newest request waits, so fast typing never queues stale work.
 * - Measures between bodies, and writes STEP files, only once every build
 *   sent before is done, so they are always of the shapes the workspace
 *   shows. One of each waits at most; a newer one replaces it, and the one
 *   replaced resolves to null.
 * - Watches the worker: a build that runs too long, a download that stalls
 *   or a crash restarts it (up to maxRestarts times), and the new worker
 *   rebuilds everything from the features. The features are the model, so a
 *   restart loses nothing.
 *
 * Plain TypeScript with an injectable worker and timers, so it is tested
 * without a browser.
 */
import type { Feature } from '@/features/cad/documents/features';
import type { BuiltEvent, ExportOutcome, KernelEvent, KernelRequest, MeasureOutcome } from '@/features/cad/engine/protocol';

export interface WorkerLike {
  postMessage(message: KernelRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<KernelEvent>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

export type KernelPhase = 'loading' | 'ready' | 'failed';

export interface KernelStatus {
  phase: KernelPhase;
  /** Download progress while loading, 0 to 1. */
  progress: number;
  loadMs?: number;
  wasmUrl?: string | null;
  /** Why it is restarting or why it failed. */
  message?: string;
  restarts: number;
}

type TimerId = ReturnType<typeof setTimeout>;

export interface KernelClientOptions {
  createWorker: () => WorkerLike;
  onStatus: (status: KernelStatus) => void;
  onBuilt: (event: BuiltEvent) => void;
  buildTimeoutMs?: number;
  stallTimeoutMs?: number;
  maxRestarts?: number;
  setTimer?: (fn: () => void, ms: number) => TimerId;
  clearTimer?: (id: TimerId) => void;
}

export const DEFAULT_BUILD_TIMEOUT_MS = 30_000;
export const DEFAULT_STALL_TIMEOUT_MS = 90_000;
export const DEFAULT_MAX_RESTARTS = 2;

interface MeasureJob {
  kind: 'measure';
  a: string;
  b: string;
  resolve: (outcome: MeasureOutcome | null) => void;
}

interface ExportJob {
  kind: 'export';
  bodies: { id: string; name: string }[];
  resolve: (outcome: ExportOutcome | null) => void;
}

type Job = MeasureJob | ExportJob;

export class KernelClient {
  private worker: WorkerLike | null = null;
  private status: KernelStatus = { phase: 'loading', progress: 0, restarts: 0 };
  private requestId = 0;
  private inFlight: number | null = null;
  private pending: Feature[] | null = null;
  private latest: Feature[] = [];
  private waiting: { measure: MeasureJob | null; export: ExportJob | null } = { measure: null, export: null };
  /** The measurement or export the worker is on, one at a time. */
  private running: { id: number; job: Job } | null = null;
  private buildTimer: TimerId | null = null;
  private stallTimer: TimerId | null = null;
  private disposed = false;

  private readonly buildTimeoutMs: number;
  private readonly stallTimeoutMs: number;
  private readonly maxRestarts: number;
  private readonly setTimer: (fn: () => void, ms: number) => TimerId;
  private readonly clearTimer: (id: TimerId) => void;

  constructor(private readonly options: KernelClientOptions) {
    this.buildTimeoutMs = options.buildTimeoutMs ?? DEFAULT_BUILD_TIMEOUT_MS;
    this.stallTimeoutMs = options.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;
    this.maxRestarts = options.maxRestarts ?? DEFAULT_MAX_RESTARTS;
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = options.clearTimer ?? ((id) => clearTimeout(id));
  }

  getStatus(): KernelStatus {
    return this.status;
  }

  start(): void {
    if (!this.disposed && !this.worker) this.spawn();
  }

  /** Ask for the model to be built. Safe to call on every change. */
  build(features: Feature[]): void {
    this.latest = features;
    this.pending = features;
    this.flush();
  }

  /**
   * The shortest distance between two built bodies, after every build sent
   * so far. Resolves to null if a newer measurement replaces this one before
   * it starts, or if the kernel stops for good.
   */
  measure(a: string, b: string): Promise<MeasureOutcome | null> {
    return new Promise((resolve) => {
      if (this.disposed || this.status.phase === 'failed') {
        resolve(null);
        return;
      }
      this.queue({ kind: 'measure', a, b, resolve });
    });
  }

  /**
   * A STEP file of the named bodies as last built, after every build sent
   * so far. Resolves to null if a newer export replaces it before it starts,
   * or if the kernel stops for good.
   */
  exportStep(bodies: { id: string; name: string }[]): Promise<ExportOutcome | null> {
    return new Promise((resolve) => {
      if (this.disposed || this.status.phase === 'failed') {
        resolve(null);
        return;
      }
      this.queue({ kind: 'export', bodies, resolve });
    });
  }

  private queue(job: Job) {
    if (job.kind === 'measure') {
      this.waiting.measure?.resolve(null);
      this.waiting.measure = job;
    } else {
      this.waiting.export?.resolve(null);
      this.waiting.export = job;
    }
    this.flush();
  }

  /** After a failure: start a fresh worker and rebuild everything. */
  retry(): void {
    if (this.disposed) return;
    this.status = { ...this.status, restarts: 0 };
    this.spawn();
  }

  dispose(): void {
    this.disposed = true;
    this.stopWorker();
    this.dropJobs();
  }

  /** Nothing will answer these any more. */
  private dropJobs() {
    this.waiting.measure?.resolve(null);
    this.waiting.export?.resolve(null);
    this.waiting = { measure: null, export: null };
  }

  private setStatus(next: KernelStatus) {
    this.status = next;
    this.options.onStatus(next);
  }

  private stopWorker() {
    this.clearBuildTimer();
    this.clearStallTimer();
    this.inFlight = null;
    // A measurement or export the old worker did not answer is asked again of the new one, after it rebuilds.
    if (this.running) {
      const { job } = this.running;
      this.running = null;
      if (this.waiting[job.kind]) job.resolve(null);
      else if (job.kind === 'measure') this.waiting.measure = job;
      else this.waiting.export = job;
    }
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.terminate();
      this.worker = null;
    }
  }

  private spawn(reason?: string) {
    this.stopWorker();
    // A new worker knows nothing: everything is rebuilt.
    this.pending = this.latest;
    const worker = this.options.createWorker();
    this.worker = worker;
    worker.onmessage = (event) => this.onEvent(worker, event.data);
    worker.onerror = (event) => {
      event.preventDefault?.();
      this.onCrash(worker, `The geometry kernel stopped (${event.message || 'no reason given'}).`);
    };
    this.setStatus({ phase: 'loading', progress: 0, restarts: this.status.restarts, message: reason });
    this.armStallTimer(worker);
  }

  private onEvent(worker: WorkerLike, event: KernelEvent) {
    if (worker !== this.worker || this.disposed) return;
    switch (event.type) {
      case 'progress':
        this.setStatus({ ...this.status, progress: Math.min(1, event.loaded / Math.max(event.total, 1)) });
        this.armStallTimer(worker);
        return;
      case 'ready':
        this.clearStallTimer();
        this.setStatus({ phase: 'ready', progress: 1, loadMs: event.loadMs, wasmUrl: event.wasmUrl, restarts: this.status.restarts });
        this.flush();
        return;
      case 'init-error':
        this.fail(event.message);
        return;
      case 'built':
        if (event.requestId !== this.inFlight) return;
        this.clearBuildTimer();
        this.inFlight = null;
        this.options.onBuilt(event);
        this.flush();
        return;
      case 'measured':
      case 'exported': {
        const run = this.running;
        if (!run || event.requestId !== run.id) return;
        this.clearBuildTimer();
        this.running = null;
        if (run.job.kind === 'measure' && event.type === 'measured') run.job.resolve(event.outcome);
        else if (run.job.kind === 'export' && event.type === 'exported') run.job.resolve(event.outcome);
        this.flush();
        return;
      }
    }
  }

  private flush() {
    if (this.status.phase !== 'ready' || this.inFlight !== null || this.running !== null || !this.worker) return;
    if (!this.pending) {
      this.flushJob(this.worker);
      return;
    }
    const features = this.pending;
    this.pending = null;
    const id = ++this.requestId;
    this.inFlight = id;
    const worker = this.worker;
    worker.postMessage({ type: 'build', requestId: id, features });
    this.buildTimer = this.setTimer(
      () => this.onCrash(worker, `A geometry update took longer than ${Math.round(this.buildTimeoutMs / 1000)} seconds.`),
      this.buildTimeoutMs,
    );
  }

  /** Builds go first: a measurement or export is only sent when no build is running or waiting. Measurements before exports. */
  private flushJob(worker: WorkerLike) {
    const job: Job | null = this.waiting.measure ?? this.waiting.export;
    if (!job) return;
    this.waiting[job.kind] = null;
    const id = ++this.requestId;
    this.running = { id, job };
    if (job.kind === 'measure') worker.postMessage({ type: 'measure', requestId: id, a: job.a, b: job.b });
    else worker.postMessage({ type: 'export-step', requestId: id, bodies: job.bodies });
    const what = job.kind === 'measure' ? 'A measurement' : 'Writing the STEP file';
    this.buildTimer = this.setTimer(() => this.onCrash(worker, `${what} took longer than ${Math.round(this.buildTimeoutMs / 1000)} seconds.`), this.buildTimeoutMs);
  }

  private onCrash(worker: WorkerLike, message: string) {
    if (worker !== this.worker || this.disposed) return;
    if (this.status.restarts >= this.maxRestarts) {
      this.fail(`${message} The kernel has stopped ${this.status.restarts + 1} times, so it was not restarted again.`);
      return;
    }
    this.status = { ...this.status, restarts: this.status.restarts + 1 };
    this.spawn(`Restarting the geometry kernel. ${message}`);
  }

  private fail(message: string) {
    this.stopWorker();
    this.dropJobs();
    this.setStatus({ phase: 'failed', progress: 0, message, restarts: this.status.restarts });
  }

  private armStallTimer(worker: WorkerLike) {
    this.clearStallTimer();
    this.stallTimer = this.setTimer(
      () => this.onCrash(worker, `The geometry kernel made no progress loading for ${Math.round(this.stallTimeoutMs / 1000)} seconds.`),
      this.stallTimeoutMs,
    );
  }

  private clearStallTimer() {
    if (this.stallTimer !== null) this.clearTimer(this.stallTimer);
    this.stallTimer = null;
  }

  private clearBuildTimer() {
    if (this.buildTimer !== null) this.clearTimer(this.buildTimer);
    this.buildTimer = null;
  }
}
