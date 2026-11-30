/**
 * The geometry worker: loads OpenCASCADE (WebAssembly) and builds features
 * off the main thread, so heavy geometry never freezes the workspace.
 *
 * It runs under the worker-only security policy in next.config.ts
 * (WORKER_CSP): the kernel's embind layer needs eval, which pages never get.
 */
import * as replicad from 'replicad';
import opencascade from 'replicad-opencascadejs';

import { describeKernelError } from '@/features/cad/engine/errors';
import { Evaluator } from '@/features/cad/engine/evaluator';
import { WASM_BYTES, transferablesOf, type BuildRequest, type ExportStepRequest, type KernelEvent, type KernelRequest, type MeasureRequest } from '@/features/cad/engine/protocol';

interface WorkerScope {
  postMessage(message: KernelEvent, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<KernelRequest>) => void): void;
}

const scope = self as unknown as WorkerScope;
const post = (event: KernelEvent, transfer: Transferable[] = []) => scope.postMessage(event, transfer);

let evaluator: Evaluator | null = null;
/** A build that arrived before the kernel was ready. Only the latest matters. */
let waiting: BuildRequest | null = null;

function handle(request: BuildRequest) {
  if (!evaluator) {
    waiting = request;
    return;
  }
  const started = performance.now();
  const out = evaluator.build(request.features);
  post({ type: 'built', requestId: request.requestId, ...out, ms: Math.round(performance.now() - started) }, transferablesOf(out.results));
}

/** Measuring uses the shapes of the last build. The client sends it only once that build is done. */
function measure(request: MeasureRequest) {
  const started = performance.now();
  const outcome = evaluator
    ? evaluator.measure(request.a, request.b)
    : { ok: false as const, a: request.a, b: request.b, message: 'The geometry kernel is still loading.' };
  post({ type: 'measured', requestId: request.requestId, outcome, ms: Math.round(performance.now() - started) });
}

/** A STEP file of the bodies as last built. The client sends it only once that build is done. */
async function exportStep(request: ExportStepRequest) {
  const started = performance.now();
  const outcome = evaluator ? await evaluator.exportStep(request.bodies) : { ok: false as const, message: 'The geometry kernel is still loading.' };
  post({ type: 'exported', requestId: request.requestId, outcome, ms: Math.round(performance.now() - started) }, outcome.ok ? [outcome.bytes] : []);
}

/**
 * Count the WebAssembly download while the kernel loads, so the workspace can
 * show real progress. The loader fetches the file itself; this wraps fetch
 * for that one call and puts it back afterwards.
 */
function watchWasmDownload(onUrl: (url: string) => void): () => void {
  const realFetch = globalThis.fetch;
  let lastReport = 0;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await realFetch(input, init);
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!/\.wasm(\?|#|$)/.test(url) || !response.body) return response;
    onUrl(url);
    let loaded = 0;
    const counter = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        loaded += chunk.byteLength;
        const now = performance.now();
        if (now - lastReport > 100) {
          lastReport = now;
          post({ type: 'progress', loaded, total: WASM_BYTES });
        }
        controller.enqueue(chunk);
      },
      flush() {
        post({ type: 'progress', loaded, total: WASM_BYTES });
      },
    });
    return new Response(response.body.pipeThrough(counter), { status: response.status, statusText: response.statusText, headers: response.headers });
  };
  return () => {
    globalThis.fetch = realFetch;
  };
}

async function load() {
  const started = performance.now();
  let wasmUrl: string | null = null;
  const restoreFetch = watchWasmDownload((url) => {
    wasmUrl = url;
  });
  try {
    const oc = await opencascade();
    replicad.setOC(oc);
    evaluator = new Evaluator({ replicad, oc });
    post({ type: 'ready', loadMs: Math.round(performance.now() - started), wasmUrl });
    if (waiting) {
      const request = waiting;
      waiting = null;
      handle(request);
    }
  } catch (e) {
    post({ type: 'init-error', message: `The geometry kernel could not start. ${describeKernelError(e).message}` });
  } finally {
    restoreFetch();
  }
}

scope.addEventListener('message', (event) => {
  if (event.data?.type === 'build') handle(event.data);
  else if (event.data?.type === 'measure') measure(event.data);
  else if (event.data?.type === 'export-step') void exportStep(event.data);
});

void load();
