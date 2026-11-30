/**
 * The workspace's handle on the geometry worker, with a fake worker and a
 * fake clock: builds wait for the kernel, fast edits are merged, and
 * timeouts, stalls and crashes restart the worker and rebuild everything, up
 * to a limit. Pure: no browser.
 * Run: npx playwright test tests/cad-client.spec.ts
 */
import { expect, test } from '@playwright/test';

import type { Feature } from '@/features/cad/documents/features';
import { KernelClient, type KernelStatus, type WorkerLike } from '@/features/cad/engine/KernelClient';
import type { BuildRequest, BuiltEvent, ExportStepRequest, KernelEvent, KernelRequest, MeasureOutcome, MeasureRequest } from '@/features/cad/engine/protocol';

class FakeWorker implements WorkerLike {
  onmessage: WorkerLike['onmessage'] = null;
  onerror: WorkerLike['onerror'] = null;
  sent: BuildRequest[] = [];
  measures: MeasureRequest[] = [];
  exports: ExportStepRequest[] = [];
  /** Every message in the order it was posted. */
  order: string[] = [];
  terminated = false;
  postMessage(message: KernelRequest) {
    this.order.push(`${message.type} ${message.requestId}`);
    if (message.type === 'build') this.sent.push(message);
    else if (message.type === 'measure') this.measures.push(message);
    else this.exports.push(message);
  }
  terminate() {
    this.terminated = true;
  }
  emit(event: KernelEvent) {
    this.onmessage?.({ data: event } as MessageEvent<KernelEvent>);
  }
  crash(message: string) {
    this.onerror?.({ message, preventDefault() {} } as unknown as ErrorEvent);
  }
  built(requestId: number): BuiltEvent {
    const event: BuiltEvent = { type: 'built', requestId, results: [], unchanged: [], removed: [], ms: 1 };
    this.emit(event);
    return event;
  }
}

type TimerId = ReturnType<typeof setTimeout>;

class FakeClock {
  private now = 0;
  private next = 0;
  private timers = new Map<number, { at: number; fn: () => void }>();
  set = (fn: () => void, ms: number): TimerId => {
    this.next += 1;
    this.timers.set(this.next, { at: this.now + ms, fn });
    return this.next as unknown as TimerId;
  };
  clear = (id: TimerId) => {
    this.timers.delete(id as unknown as number);
  };
  advance(ms: number) {
    this.now += ms;
    for (const [id, t] of [...this.timers]) {
      if (t.at <= this.now && this.timers.has(id)) {
        this.timers.delete(id);
        t.fn();
      }
    }
  }
}

const feature = (id: string, length = 1000): Feature => ({ id, name: id, visible: true, type: 'box', params: { length, width: 1000, height: 1000, x: 0, y: 0, z: 0 } });

function setup(maxRestarts = 2) {
  const workers: FakeWorker[] = [];
  const statuses: KernelStatus[] = [];
  const built: BuiltEvent[] = [];
  const clock = new FakeClock();
  const client = new KernelClient({
    createWorker: () => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    },
    onStatus: (s) => statuses.push(s),
    onBuilt: (e) => built.push(e),
    buildTimeoutMs: 30_000,
    stallTimeoutMs: 90_000,
    maxRestarts,
    setTimer: clock.set,
    clearTimer: clock.clear,
  });
  const last = () => workers[workers.length - 1];
  return { client, workers, statuses, built, clock, last };
}

test('builds wait until the kernel is ready, then the latest features go once', () => {
  const { client, last, statuses } = setup();
  client.start();
  client.build([feature('a')]);
  client.build([feature('a'), feature('b')]);
  expect(last().sent).toEqual([]);
  last().emit({ type: 'progress', loaded: 11_000_000, total: 22_000_000 });
  expect(statuses.at(-1)).toMatchObject({ phase: 'loading', progress: 0.5 });
  last().emit({ type: 'ready', loadMs: 900, wasmUrl: '/k.wasm' });
  expect(statuses.at(-1)).toMatchObject({ phase: 'ready', progress: 1, loadMs: 900, wasmUrl: '/k.wasm' });
  expect(last().sent).toHaveLength(1);
  expect(last().sent[0].features.map((f) => f.id)).toEqual(['a', 'b']);
});

test('while a build runs, only the newest edit waits; stale replies are ignored', () => {
  const { client, last, built } = setup();
  client.start();
  last().emit({ type: 'ready', loadMs: 1, wasmUrl: null });
  client.build([feature('a', 1000)]);
  client.build([feature('a', 2000)]);
  client.build([feature('a', 3000)]);
  expect(last().sent).toHaveLength(1);

  last().built(999);
  expect(built).toHaveLength(0);

  last().built(last().sent[0].requestId);
  expect(built).toHaveLength(1);
  expect(last().sent).toHaveLength(2);
  expect((last().sent[1].features[0].params as { length: number }).length).toBe(3000);
});

test('a build that runs too long restarts the worker, which rebuilds everything', () => {
  const { client, workers, last, statuses, clock } = setup();
  client.start();
  last().emit({ type: 'ready', loadMs: 1, wasmUrl: null });
  client.build([feature('a'), feature('b')]);
  clock.advance(30_000);

  expect(workers[0].terminated).toBe(true);
  expect(workers).toHaveLength(2);
  expect(statuses.at(-1)).toMatchObject({ phase: 'loading', restarts: 1 });
  expect(statuses.at(-1)?.message).toMatch(/longer than 30 seconds/);
  last().emit({ type: 'ready', loadMs: 1, wasmUrl: null });
  expect(last().sent[0].features.map((f) => f.id)).toEqual(['a', 'b']);
});

test('a download that stops making progress restarts the worker', () => {
  const { client, workers, clock, last } = setup();
  client.start();
  clock.advance(60_000);
  last().emit({ type: 'progress', loaded: 1, total: 10 });
  clock.advance(60_000);
  expect(workers).toHaveLength(1);
  clock.advance(30_000);
  expect(workers).toHaveLength(2);
});

test('after too many crashes it stops and says so; Retry starts afresh', () => {
  const { client, workers, last, statuses } = setup(2);
  client.start();
  client.build([feature('a')]);
  last().crash('out of memory');
  last().crash('out of memory');
  expect(workers).toHaveLength(3);
  last().crash('out of memory');
  expect(workers).toHaveLength(3);
  expect(last().terminated).toBe(true);
  const failed = statuses.at(-1);
  expect(failed?.phase).toBe('failed');
  expect(failed?.message).toMatch(/out of memory/);
  expect(failed?.message).toMatch(/stopped 3 times/);

  client.retry();
  expect(workers).toHaveLength(4);
  expect(statuses.at(-1)).toMatchObject({ phase: 'loading', restarts: 0 });
  last().emit({ type: 'ready', loadMs: 1, wasmUrl: null });
  expect(last().sent[0].features.map((f) => f.id)).toEqual(['a']);
});

test('a kernel that cannot start reports why', () => {
  const { client, last, statuses } = setup();
  client.start();
  last().emit({ type: 'init-error', message: 'The geometry kernel could not start. WebAssembly is blocked.' });
  expect(statuses.at(-1)).toMatchObject({ phase: 'failed', message: 'The geometry kernel could not start. WebAssembly is blocked.' });
  expect(last().terminated).toBe(true);
});

test('messages from a replaced worker are ignored', () => {
  const { client, workers, last, built } = setup();
  client.start();
  workers[0].emit({ type: 'ready', loadMs: 1, wasmUrl: null });
  client.build([feature('a')]);
  const oldRequest = workers[0].sent[0].requestId;
  workers[0].crash('boom');
  workers[0].built(oldRequest);
  expect(built).toHaveLength(0);
  expect(last()).not.toBe(workers[0]);
});

test('dispose stops the worker and ignores anything after', () => {
  const { client, last, built, statuses } = setup();
  client.start();
  const w = last();
  client.dispose();
  expect(w.terminated).toBe(true);
  const before = statuses.length;
  w.emit({ type: 'ready', loadMs: 1, wasmUrl: null });
  client.build([feature('a')]);
  expect(statuses).toHaveLength(before);
  expect(built).toHaveLength(0);
});

const answer = (request: MeasureRequest, distanceMm: number): MeasureOutcome => ({
  ok: true, a: request.a, b: request.b, keyA: 'ka', keyB: 'kb', distanceMm, pointA: [0, 0, 0], pointB: [distanceMm, 0, 0], contact: 'apart', overlapMm3: 0, inner: null,
});

test('a measurement waits for every build sent before it, so it measures the shapes on screen', async () => {
  const { client, last } = setup();
  client.start();
  last().emit({ type: 'ready', loadMs: 1, wasmUrl: null });
  client.build([feature('a'), feature('b')]);
  const result = client.measure('a', 'b');
  client.build([feature('a', 2000), feature('b')]); // an edit while the first build runs
  expect(last().measures).toHaveLength(0);
  last().built(last().sent[0].requestId);
  expect(last().measures).toHaveLength(0); // the edit is built first
  last().built(last().sent[1].requestId);
  expect(last().order).toEqual(['build 1', 'build 2', 'measure 3']);
  const request = last().measures[0];
  expect(request).toMatchObject({ type: 'measure', a: 'a', b: 'b' });
  last().emit({ type: 'measured', requestId: request.requestId, outcome: answer(request, 1500), ms: 1 });
  expect(await result).toMatchObject({ ok: true, distanceMm: 1500 });
});

test('a newer measurement replaces one still waiting; builds still go first', async () => {
  const { client, last } = setup();
  client.start();
  const first = client.measure('a', 'b');
  const second = client.measure('a', 'c');
  expect(await first).toBeNull();
  last().emit({ type: 'ready', loadMs: 1, wasmUrl: null });
  // A new worker always builds the whole model first, even an empty one.
  expect(last().order).toEqual(['build 1']);
  last().built(last().sent[0].requestId);
  expect(last().measures.map((m) => m.b)).toEqual(['c']);
  // A build asked for while a measurement runs waits for it, then goes next.
  client.build([feature('a')]);
  expect(last().sent).toHaveLength(1);
  last().emit({ type: 'measured', requestId: last().measures[0].requestId, outcome: answer(last().measures[0], 10), ms: 1 });
  expect(await second).toMatchObject({ ok: true, b: 'c' });
  expect(last().sent).toHaveLength(2);
});

test('a measurement lost in a crash is asked again of the new worker, after it rebuilds; a dead kernel answers null', async () => {
  const { client, workers, last, clock } = setup(1);
  client.start();
  last().emit({ type: 'ready', loadMs: 1, wasmUrl: null });
  last().built(last().sent[0].requestId);
  const result = client.measure('a', 'b');
  expect(workers[0].measures).toHaveLength(1);
  workers[0].crash('out of memory');
  expect(workers).toHaveLength(2);
  last().emit({ type: 'ready', loadMs: 1, wasmUrl: null });
  last().built(last().sent[0].requestId);
  expect(last().order).toEqual(['build 3', 'measure 4']);
  last().emit({ type: 'measured', requestId: last().measures[0].requestId, outcome: answer(last().measures[0], 5), ms: 1 });
  expect(await result).toMatchObject({ ok: true, distanceMm: 5 });

  // A measurement that hangs past the time limit restarts the worker; past the restart limit the kernel stops.
  const hung = client.measure('a', 'b');
  clock.advance(30_000);
  expect(await hung).toBeNull();
  expect(await client.measure('a', 'b')).toBeNull();
});

test('a STEP export waits for the builds, and for a measurement asked first; the file comes back as bytes', async () => {
  const { client, last } = setup();
  client.start();
  last().emit({ type: 'ready', loadMs: 1, wasmUrl: null });
  client.build([feature('a')]);
  const file = client.exportStep([{ id: 'a', name: 'Box 1' }]);
  const distance = client.measure('a', 'b');
  // A new worker's first (empty) build, then the box: both before anything else.
  last().built(last().sent[0].requestId);
  expect(last().order).toEqual(['build 1', 'build 2']);
  last().built(last().sent[1].requestId);
  // Then the measurement, then the export.
  expect(last().order).toEqual(['build 1', 'build 2', 'measure 3']);
  last().emit({ type: 'measured', requestId: 3, outcome: answer(last().measures[0], 1), ms: 1 });
  expect(await distance).toMatchObject({ ok: true });
  expect(last().order).toEqual(['build 1', 'build 2', 'measure 3', 'export-step 4']);
  expect(last().exports[0].bodies).toEqual([{ id: 'a', name: 'Box 1' }]);
  const bytes = new TextEncoder().encode('ISO-10303-21;').buffer as ArrayBuffer;
  last().emit({ type: 'exported', requestId: 4, outcome: { ok: true, bytes, bodies: 1 }, ms: 5 });
  expect(await file).toEqual({ ok: true, bytes, bodies: 1 });
});
