'use client';

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { Object3D } from 'three';

import { createGeometryWorker } from '@/features/cad/engine/createGeometryWorker';
import { KernelClient } from '@/features/cad/engine/KernelClient';
import { MeshCache } from '@/features/cad/engine/meshCache';
import type { BuiltEvent, ExportOutcome } from '@/features/cad/engine/protocol';
import { useCadStoreApi } from '@/features/cad/state/CadStoreProvider';
import { measureQuery, type BuildSummary, type CadState } from '@/features/cad/state/store';

interface KernelContextValue {
  meshes: MeshCache;
  /** Start a fresh geometry worker after a failure. */
  retry: () => void;
  /** A STEP file of the named bodies' exact shapes, once every build sent so far is done; null if replaced or the kernel stopped. */
  exportStep: (bodies: { id: string; name: string }[]) => Promise<ExportOutcome | null>;
  /** The view's group of model bodies (FeatureMeshes), for exporting what the view shows. */
  modelRef: RefObject<Object3D | null>;
}

const KernelContext = createContext<KernelContextValue | null>(null);

function summarise(event: BuiltEvent): BuildSummary[] {
  return event.results.map((r) =>
    r.state === 'ok'
      ? { id: r.id, key: r.key, state: 'ok', volumeMm3: r.volumeMm3, areaMm2: r.areaMm2, bounds: r.bounds }
      : { id: r.id, key: r.key, state: 'error', code: r.code, message: r.message },
  );
}

/**
 * Starts the geometry worker for this workspace and keeps it in step with
 * the model: every change to the features is sent to the worker, and its
 * results update the meshes and each feature's status. While the Measure
 * tool is open, it measures again whenever either body's shape changes.
 */
export function KernelProvider({ children }: { children: ReactNode }) {
  const api = useCadStoreApi();
  const [meshes] = useState(() => new MeshCache());
  const clientRef = useRef<KernelClient | null>(null);
  const modelRef = useRef<Object3D | null>(null);

  useEffect(() => {
    const client = new KernelClient({
      createWorker: createGeometryWorker,
      onStatus: (status) => api.getState().setKernel(status),
      onBuilt: (event) => {
        meshes.apply(event);
        const state = api.getState();
        state.applyBuild(summarise(event), event.removed, event.unchanged);
        if (state.fitPending && event.results.some((r) => r.state === 'ok')) {
          state.clearFitPending();
          state.requestView({ kind: 'fit' });
        }
      },
    });
    clientRef.current = client;
    client.start();
    client.build(api.getState().features);

    // The last pair of shapes asked about, so each is measured once.
    let asked = '';
    const measureIfNeeded = (state: CadState) => {
      const q = measureQuery(state);
      const ask = q ? `${q.a}:${q.keyA}|${q.b}:${q.keyB}` : '';
      if (ask === asked && (!q || state.measure?.outcome)) return;
      asked = ask;
      if (!q) return;
      void client.measure(q.a, q.b).then((outcome) => {
        if (outcome) api.getState().setMeasureOutcome(outcome);
      });
    };
    measureIfNeeded(api.getState());
    const unsubscribe = api.subscribe((state, prev) => {
      if (state.features !== prev.features) client.build(state.features);
      if (state.measure !== prev.measure || state.featureStatus !== prev.featureStatus) measureIfNeeded(state);
    });
    return () => {
      unsubscribe();
      client.dispose();
      clientRef.current = null;
      meshes.clear();
    };
  }, [api, meshes]);

  const value = useMemo<KernelContextValue>(
    () => ({
      meshes,
      retry: () => clientRef.current?.retry(),
      exportStep: (bodies) => clientRef.current?.exportStep(bodies) ?? Promise.resolve(null),
      modelRef,
    }),
    [meshes],
  );
  return <KernelContext.Provider value={value}>{children}</KernelContext.Provider>;
}

export function useKernel(): KernelContextValue {
  const value = useContext(KernelContext);
  if (!value) throw new Error('useKernel must be used inside <KernelProvider>.');
  return value;
}
