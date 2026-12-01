'use client';

import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';

import { FeatureTree } from '@/features/cad/components/FeatureTree';
import { LicencesDialog } from '@/features/cad/components/LicencesDialog';
import { PropertiesPanel } from '@/features/cad/components/PropertiesPanel';
import { SettingsPopover } from '@/features/cad/components/SettingsPopover';
import { StatusBar } from '@/features/cad/components/StatusBar';
import { Toolbar } from '@/features/cad/components/Toolbar';
import { ViewButtons } from '@/features/cad/components/ViewButtons';
import { KernelProvider } from '@/features/cad/engine/KernelProvider';
import { ExportDialog } from '@/features/cad/components/ExportDialog';
import { LocalCopyOffer, ProjectsDialog, SaveProblem } from '@/features/cad/components/ProjectsDialog';
import { WorkspaceErrorBoundary } from '@/features/cad/components/WorkspaceErrorBoundary';
import { CloudProvider, useCloud } from '@/features/cad/persistence/CloudProvider';
import { CadStoreProvider, useCad, useCadStoreApi } from '@/features/cad/state/CadStoreProvider';

// three.js, React Three Fiber and Drei arrive in their own chunk, after the panels are already usable.
const Viewport = dynamic(() => import('@/features/cad/viewport/Viewport'), {
  ssr: false,
  loading: () => (
    <div className="absolute inset-0 flex items-center justify-center bg-[#F3F4F8]" role="status">
      <p className="text-sm text-ink-soft">Loading the 3D view…</p>
    </div>
  ),
});

/** Below this width the side panels start closed and open over the view. */
const COMPACT_QUERY = '(max-width: 1023px)';

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT';
}

function useShortcuts() {
  const api = useCadStoreApi();
  const cloud = useCloud();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Ctrl+S saves even from a text field, rather than the browser saving the page.
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void cloud.save();
        return;
      }
      // Inside a text field the browser's own undo and keys apply.
      if (e.defaultPrevented || e.altKey || isTyping(e.target)) return;
      const s = api.getState();
      if (e.ctrlKey || e.metaKey) {
        const key = e.key.toLowerCase();
        if (key === 'z' && !e.shiftKey) s.undo();
        else if ((key === 'z' && e.shiftKey) || key === 'y') s.redo();
        else return;
        e.preventDefault();
        return;
      }
      switch (e.key) {
        case 'Escape':
          // Closes the innermost thing first.
          if (s.exportOpen) s.setExportOpen(false);
          else if (s.projectsOpen) s.setProjectsOpen(false);
          else if (s.licencesOpen) s.setLicencesOpen(false);
          else if (s.settingsOpen) s.setSettingsOpen(false);
          else if (s.draft) s.cancelDraft();
          else if (s.measure) s.closeMeasure();
          else s.select(null);
          break;
        case 'f':
        case 'F':
          s.requestView({ kind: 'fit' });
          break;
        case 'i':
        case 'I':
          s.requestView({ kind: 'preset', preset: 'iso' });
          break;
        case 't':
        case 'T':
          s.requestView({ kind: 'preset', preset: 'top' });
          break;
        case 'g':
        case 'G':
          s.toggleGrid();
          break;
        case 'Delete':
        case 'Backspace':
          // Undo brings it back. A feature that is part of an operation is not deleted (the store says why).
          if (s.selection?.kind !== 'feature') return;
          s.removeFeature(s.selection.id);
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [api, cloud]);
}

function WorkspaceLayout() {
  useShortcuts();
  const treeOpen = useCad((s) => s.panels.tree);
  const inspectorOpen = useCad((s) => s.panels.inspector);
  const settingsOpen = useCad((s) => s.settingsOpen);
  const licencesOpen = useCad((s) => s.licencesOpen);
  const projectsOpen = useCad((s) => s.projectsOpen);
  const exportOpen = useCad((s) => s.exportOpen);

  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden bg-kr-neutral-50 text-ink">
      <Toolbar />
      <SaveProblem />
      <LocalCopyOffer />
      <div className="relative flex min-h-0 flex-1">
        {treeOpen && (
          <div className="absolute inset-y-0 left-0 z-20 w-64 border-r border-forest-line shadow-xl lg:static lg:z-auto lg:shrink-0 lg:shadow-none">
            <FeatureTree />
          </div>
        )}
        <main className="relative min-w-0 flex-1" aria-label="3D view">
          <Viewport />
          <ViewButtons />
        </main>
        {inspectorOpen && (
          <div className="absolute inset-y-0 right-0 z-20 w-72 border-l border-forest-line shadow-xl lg:static lg:z-auto lg:shrink-0 lg:shadow-none">
            <PropertiesPanel />
          </div>
        )}
        {settingsOpen && <SettingsPopover />}
      </div>
      <StatusBar />
      {licencesOpen && <LicencesDialog />}
      {projectsOpen && <ProjectsDialog />}
      {exportOpen && <ExportDialog />}
    </div>
  );
}

/** The CAD editing screen. Client-only: it is loaded with ssr: false, so window is available here. */
export function CadWorkspace() {
  const [compact] = useState(() => window.matchMedia(COMPACT_QUERY).matches);
  return (
    <CadStoreProvider options={{ compact }}>
      <WorkspaceErrorBoundary>
        <KernelProvider>
          <CloudProvider>
            <WorkspaceLayout />
          </CloudProvider>
        </KernelProvider>
      </WorkspaceErrorBoundary>
    </CadStoreProvider>
  );
}
