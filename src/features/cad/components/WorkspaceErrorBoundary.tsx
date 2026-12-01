'use client';

import { Component, useEffect, type ErrorInfo, type ReactNode } from 'react';

import { serializeDocument } from '@/features/cad/documents/document';
import { downloadFile, fileStem } from '@/features/cad/exporters/download';
import { browserStorage, writeLocalCopy } from '@/features/cad/persistence/localCopy';
import { useCadStoreApi } from '@/features/cad/state/CadStoreProvider';

/** What is shown when the workspace stops on an error: the model is still in memory, so it can be kept. */
function CrashScreen({ error }: { error: Error }) {
  const api = useCadStoreApi();
  // Keep the copy on this device now, so a reload offers it back.
  useEffect(() => {
    const s = api.getState();
    if (s.features.length > 0) writeLocalCopy(browserStorage(), s.toDocument(), { at: new Date().toISOString(), projectId: s.cloud.id, revision: s.cloud.revision });
  }, [api]);
  const download = () => {
    const s = api.getState();
    downloadFile(`${fileStem(s.projectName)}.kashforge.json`, serializeDocument(s.toDocument()), 'application/json');
  };
  return (
    <div role="alert" className="flex h-[100dvh] items-center justify-center bg-kr-neutral-50 p-6 text-ink">
      <div className="max-w-md space-y-3 rounded-lg bg-white p-6 text-sm shadow-xl">
        <h1 className="text-base font-semibold">KashForge stopped on an error</h1>
        <p>Your model is safe: a copy is kept on this device and is offered back when you reload. You can also download it as a project file now.</p>
        <p className="rounded bg-kr-neutral-50 p-2 font-mono text-xs text-ink-soft">{error.message || 'Unknown error'}</p>
        <div className="flex gap-2">
          <button type="button" onClick={download} className="rounded-md bg-forest px-3 py-2 text-sm font-semibold text-white hover:bg-forest-deep">
            Download your project file
          </button>
          <button type="button" onClick={() => window.location.reload()} className="rounded-md border border-forest-line px-3 py-2 text-sm font-medium hover:bg-forest-soft">
            Reload
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Catches an error anywhere in the workspace so it never ends on a blank
 * page with the model lost. Sits inside the store's provider, so the model
 * is still there to download and keep.
 */
export class WorkspaceErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[cad] the workspace stopped on an error', error, info.componentStack);
  }

  render() {
    return this.state.error ? <CrashScreen error={this.state.error} /> : this.props.children;
  }
}
