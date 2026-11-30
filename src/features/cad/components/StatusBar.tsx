'use client';

import { datumById } from '@/features/cad/datums';
import { useKernel } from '@/features/cad/engine/KernelProvider';
import { SaveStatus } from '@/features/cad/components/ProjectsDialog';
import { useCad, useCadStoreApi } from '@/features/cad/state/CadStoreProvider';
import { formatMm, formatNumber } from '@/features/cad/types/units';

function KernelStatus() {
  const kernel = useCad((s) => s.kernel);
  const { retry } = useKernel();

  if (kernel.phase === 'failed') {
    return (
      <span className="flex items-center gap-2 text-red-700" data-testid="cad-kernel" title={kernel.message}>
        Geometry kernel failed
        <button type="button" onClick={retry} className="rounded border border-red-300 px-1.5 py-px font-medium hover:bg-red-50">
          Retry
        </button>
      </span>
    );
  }
  if (kernel.phase === 'loading') {
    const pct = Math.round(kernel.progress * 100);
    return (
      <span className="flex items-center gap-2" data-testid="cad-kernel" title={kernel.message ?? 'Downloading OpenCASCADE (7.2 MB compressed). Later visits load it from this device.'}>
        {kernel.message ? 'Restarting geometry kernel…' : `Loading geometry kernel ${pct}%`}
        <span className="h-1.5 w-20 overflow-hidden rounded-full bg-kr-neutral-100" role="progressbar" aria-label="Geometry kernel download" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <span className="block h-full bg-forest transition-[width]" style={{ width: `${pct}%` }} />
        </span>
      </span>
    );
  }
  return (
    <span data-testid="cad-kernel" title={kernel.loadMs !== undefined ? `Loaded in ${(kernel.loadMs / 1000).toFixed(1)} s` : undefined}>
      OpenCASCADE ready
    </span>
  );
}

export function StatusBar() {
  const api = useCadStoreApi();
  const cursor = useCad((s) => s.cursorMm);
  const gridMm = useCad((s) => s.gridMm);
  const snap = useCad((s) => s.snap);
  const selectedName = useCad((s) => {
    if (s.selection?.kind === 'datum') return datumById(s.selection.id).name;
    if (s.selection?.kind === 'feature') {
      const id = s.selection.id;
      return s.features.find((f) => f.id === id)?.name ?? 'nothing';
    }
    return 'nothing';
  });

  return (
    <footer className="flex h-8 shrink-0 items-center gap-4 overflow-hidden whitespace-nowrap border-t border-forest-line bg-white px-3 text-xs text-ink-soft">
      <span data-testid="cad-cursor" className="font-mono tabular-nums text-ink" title="Pointer position on the floor (XY) plane">
        {cursor ? `X ${formatNumber(cursor.x)}  Y ${formatNumber(cursor.y)} mm` : 'X –  Y – mm'}
      </span>
      <span data-testid="cad-grid-status">
        Grid {formatMm(gridMm)} · Snap {snap ? 'on' : 'off'}
      </span>
      <span className="hidden md:inline">Selected: {selectedName}</span>
      <span className="ml-auto">
        <SaveStatus />
      </span>
      <span className="hidden sm:flex">
        <KernelStatus />
      </span>
      <button type="button" onClick={() => api.getState().setLicencesOpen(true)} className="hover:text-ink hover:underline">
        Licences
      </button>
      <span>Units: mm</span>
    </footer>
  );
}
