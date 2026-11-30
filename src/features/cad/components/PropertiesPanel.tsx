'use client';

import type { ReactNode } from 'react';

import { DraftForm, FeatureProperties, NameField } from '@/features/cad/components/FeatureForms';
import { MeasurePanel } from '@/features/cad/components/MeasurePanel';
import { PanelHeader } from '@/features/cad/components/PanelHeader';
import { axisName, datumById, planeYAxis, type DatumId } from '@/features/cad/datums';
import { useCad, useCadStoreApi } from '@/features/cad/state/CadStoreProvider';
import { formatMm } from '@/features/cad/types/units';

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <dt className="text-xs text-ink-soft">{label}</dt>
      <dd className="text-right font-mono text-xs tabular-nums text-ink">{children}</dd>
    </div>
  );
}

function DatumProperties({ id }: { id: DatumId }) {
  const api = useCadStoreApi();
  const plane = datumById(id);
  const shown = useCad((s) => s.datumVisible[id]);
  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-base font-semibold text-ink">{plane.name}</h3>
        <p className="text-xs text-ink-soft">Datum plane · construction geometry · {plane.role.toLowerCase()}</p>
      </div>
      <dl className="divide-y divide-forest-line/60 border-y border-forest-line/60">
        <Row label="Origin">0, 0, 0 mm</Row>
        <Row label="Normal">{axisName(plane.normal)}</Row>
        <Row label="Plane X axis">{axisName(plane.xAxis)}</Row>
        <Row label="Plane Y axis">{axisName(planeYAxis(plane))}</Row>
      </dl>
      <label className="flex items-center gap-2 text-sm text-ink">
        <input
          type="checkbox"
          checked={shown}
          onChange={(e) => api.getState().setDatumVisible(id, e.target.checked)}
          className="rounded border-forest-line text-forest focus:ring-forest/30"
        />
        Show in the view
      </label>
      <p className="text-xs text-ink-soft">Datum planes are fixed. Sketch places outlines on them.</p>
    </div>
  );
}

function WorkspaceProperties() {
  const api = useCadStoreApi();
  const gridMm = useCad((s) => s.gridMm);
  const snap = useCad((s) => s.snap);
  const featureCount = useCad((s) => s.features.length);
  const projectName = useCad((s) => s.projectName);
  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-base font-semibold text-ink">{projectName}</h3>
        <p className="text-xs text-ink-soft">Nothing selected. Pick a plane or a solid in the model tree or in the view.</p>
      </div>
      <NameField key={projectName} id="cad-project-name" label="Project name" value={projectName} onRename={(name) => api.getState().renameProject(name)} />
      <dl className="divide-y divide-forest-line/60 border-y border-forest-line/60">
        <Row label="Units">millimetres</Row>
        <Row label="Up axis">+Z</Row>
        <Row label="Features">{featureCount}</Row>
        <Row label="Grid">{formatMm(gridMm)}</Row>
        <Row label="Snapping">{snap ? 'on' : 'off'}</Row>
      </dl>
      <p className="text-xs text-ink-soft">Change the grid and snapping in Settings.</p>
    </div>
  );
}

function Content() {
  const draft = useCad((s) => s.draft);
  const measuring = useCad((s) => s.measure !== null);
  const selection = useCad((s) => s.selection);
  const feature = useCad((s) => (s.selection?.kind === 'feature' ? s.features.find((f) => f.id === s.selection?.id) : undefined));
  // Keys remount the forms, so nothing typed for one feature or draft shows up on another.
  if (draft) return <DraftForm key={draft.id} />;
  if (measuring) return <MeasurePanel />;
  if (feature) return <FeatureProperties key={feature.id} feature={feature} />;
  if (selection?.kind === 'datum') return <DatumProperties id={selection.id} />;
  return <WorkspaceProperties />;
}

export function PropertiesPanel() {
  const api = useCadStoreApi();
  return (
    <aside aria-label="Properties" className="flex h-full flex-col bg-white">
      <PanelHeader title="Properties" closeLabel="Hide properties" onClose={() => api.getState().setPanel('inspector', false)} />
      <div className="flex-1 overflow-y-auto p-3">
        <Content />
      </div>
    </aside>
  );
}
