'use client';

import { Loader2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { serializeDocument } from '@/features/cad/documents/document';
import { shownBodyIds } from '@/features/cad/documents/graph';
import { useKernel } from '@/features/cad/engine/KernelProvider';
import { downloadFile, fileStem } from '@/features/cad/exporters/download';
import { exportGlb } from '@/features/cad/exporters/glb';
import { binaryStl, type TrianglePart } from '@/features/cad/exporters/stl';
import { useCad, useCadStoreApi } from '@/features/cad/state/CadStoreProvider';

type Format = 'project' | 'step' | 'stl' | 'glb';

/** What each file is, said plainly: only the project file and STEP are exact. */
const FORMATS: { id: Format; title: string; about: string }[] = [
  { id: 'project', title: 'KashForge project (.kashforge.json)', about: 'The whole model: every feature and value, exactly. Opens again in KashForge, on any device.' },
  {
    id: 'step',
    title: 'STEP (.step)',
    about: 'Exact solids for other CAD software (AP214, millimetres), written by OpenCASCADE. Chambers and cold stores give their panels; the bins, racking and cooling units inside are drawn, not modelled, so they are not in it.',
  },
  { id: 'stl', title: 'STL (.stl)', about: 'A triangle mesh of the solids, in millimetres, for 3D printing and mesh viewers. Not exact CAD data: curves become flat facets.' },
  {
    id: 'glb',
    title: 'GLB (.glb)',
    about: 'A triangle mesh of what the view shows, with colours, bins and racking, in metres, for web and AR viewers. Not exact CAD data.',
  },
];

/** Download the model in a chosen format. Files are made in this page; nothing is uploaded. */
export function ExportDialog() {
  const api = useCadStoreApi();
  const { meshes, exportStep, modelRef } = useKernel();
  const features = useCad((s) => s.features);
  const statuses = useCad((s) => s.featureStatus);
  const [busy, setBusy] = useState<Format | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => closeRef.current?.focus(), []);
  const close = () => api.getState().setExportOpen(false);

  // What is shown and built: hidden solids and ones that failed to build are left out.
  const bodies = shownBodyIds(features).filter((id) => statuses[id]?.state === 'ok');
  const nameOf = (id: string) => features.find((f) => f.id === id)?.name ?? id;

  const run = async (format: Format) => {
    const s = api.getState();
    const stem = fileStem(s.projectName);
    setBusy(format);
    setError(null);
    setDone(null);
    try {
      if (format === 'project') {
        downloadFile(`${stem}.kashforge.json`, serializeDocument(s.toDocument()), 'application/json');
      } else if (format === 'step') {
        const r = await exportStep(bodies.map((id) => ({ id, name: nameOf(id) })));
        if (!r) throw new Error('The geometry kernel stopped before the STEP file was written. Retry it from the status bar.');
        if (!r.ok) throw new Error(r.message);
        downloadFile(`${stem}.step`, r.bytes, 'model/step');
      } else if (format === 'stl') {
        const parts: TrianglePart[] = bodies.flatMap((id) => {
          const geometry = meshes.get(id)?.geometry;
          const index = geometry?.getIndex();
          return geometry && index ? [{ positions: geometry.getAttribute('position').array, indices: index.array }] : [];
        });
        downloadFile(`${stem}.stl`, binaryStl(parts, `KashForge triangle mesh, millimetres: ${s.projectName}`), 'model/stl');
      } else {
        if (!modelRef.current) throw new Error('The 3D view is not ready yet.');
        downloadFile(`${stem}.glb`, await exportGlb(modelRef.current), 'model/gltf-binary');
      }
      setDone(FORMATS.find((f) => f.id === format)?.title ?? format);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The file could not be made.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/30 p-4" onClick={close}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="cad-export-title"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[85dvh] w-full max-w-lg space-y-3 overflow-y-auto rounded-lg bg-white p-5 text-sm text-ink shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4">
          <h2 id="cad-export-title" className="text-base font-semibold">
            Export
          </h2>
          <button ref={closeRef} type="button" onClick={close} aria-label="Close" className="rounded p-1 text-ink-soft hover:bg-forest-soft hover:text-ink">
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
        <p className="text-xs text-ink-soft">
          {bodies.length === 0
            ? 'Nothing is shown and built yet: the project file can still be saved.'
            : `${bodies.length} ${bodies.length === 1 ? 'body' : 'bodies'} shown and built. Hidden ones are left out. Files are made in this page; nothing is uploaded.`}
        </p>
        <ul className="divide-y divide-forest-line/60">
          {FORMATS.map((f) => (
            <li key={f.id} className="flex items-start gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{f.title}</p>
                <p className="text-xs text-ink-soft">{f.about}</p>
              </div>
              <button
                type="button"
                disabled={busy !== null || (f.id !== 'project' && bodies.length === 0)}
                onClick={() => void run(f.id)}
                aria-label={`Download ${f.title}`}
                className="flex shrink-0 items-center gap-1.5 rounded-md bg-forest px-2.5 py-1 text-xs font-semibold text-white hover:bg-forest-deep disabled:opacity-50"
              >
                {busy === f.id && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
                Download
              </button>
            </li>
          ))}
        </ul>
        {error && (
          <p role="alert" className="text-xs text-red-700">
            {error}
          </p>
        )}
        {done && (
          <p role="status" className="text-xs text-forest-deep">
            {done}: download started.
          </p>
        )}
      </div>
    </div>
  );
}
