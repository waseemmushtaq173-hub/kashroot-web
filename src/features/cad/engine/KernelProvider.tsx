'use client';

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { createGeometryWorker } from '@/features/cad/engine/createGeometryWorker';
import { KernelClient } from '@/features/cad/engine/KernelClient';
import { MeshCache } from '@/features/cad/engine/meshCache';
import type { BuiltEvent } from '@/features/cad/engine/protocol';
import { useCadStoreApi } from '@/features/cad/state/CadStoreProvider';
import type { BuildSummary } from '@/features/cad/state/store';

interface KernelContextValue {
  meshes: MeshCache;
  /** Start a fresh geometry worker after a failure. */
  retry: () => void;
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
 * results update the meshes and each feature's status.
 */
export function KernelProvider({ children }: { children: ReactNode }) {
  const api = useCadStoreApi();
  const [meshes] = useState(() => new MeshCache());
  const clientRef = useRef<KernelClient | null>(null);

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
    const unsubscribe = api.subscribe((state, prev) => {
      if (state.features !== prev.features) client.build(state.features);
    });
    return () => {
      unsubscribe();
      client.dispose();
      clientRef.current = null;
      meshes.clear();
    };
  }, [api, meshes]);

  const value = useMemo<KernelContextValue>(() => ({ meshes, retry: () => clientRef.current?.retry() }), [meshes]);
  return <KernelContext.Provider value={value}>{children}</KernelContext.Provider>;
}

export function useKernel(): KernelContextValue {
  const value = useContext(KernelContext);
  if (!value) throw new Error('useKernel must be used inside <KernelProvider>.');
  return value;
}
