'use client';

import { X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';

import { useCad, useCadStoreApi } from '@/features/cad/state/CadStoreProvider';

/** Commit of the replicad repository tagged v1.2.1: the source and build recipe of the WASM file this page loads. */
const REPLICAD_COMMIT = '5e4ad9bb5a35bb9ae0571e91c25fa1897ba0570c';

function Out({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="font-medium text-forest underline underline-offset-2">
      {children}
    </a>
  );
}

/**
 * Open-source notices for the geometry kernel. OpenCASCADE is LGPL 2.1
 * (with the Open CASCADE exception): people using this app have the right
 * to know it is used, to read the licence, to get the exact source, and to
 * run the app with a modified kernel. The kernel is loaded as its own file,
 * named below, so it can be replaced.
 */
export function LicencesDialog() {
  const api = useCadStoreApi();
  const wasmUrl = useCad((s) => s.kernel.wasmUrl);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => closeRef.current?.focus(), []);
  const close = () => api.getState().setLicencesOpen(false);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/30 p-4" onClick={close}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="cad-licences-title"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[85dvh] w-full max-w-lg space-y-3 overflow-y-auto rounded-lg bg-white p-5 text-sm text-ink shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4">
          <h2 id="cad-licences-title" className="text-base font-semibold">
            Open-source software in KashForge
          </h2>
          <button ref={closeRef} type="button" onClick={close} aria-label="Close" className="rounded p-1 text-ink-soft hover:bg-forest-soft hover:text-ink">
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        <section className="space-y-2">
          <h3 className="font-semibold">Open CASCADE Technology 8.0</h3>
          <p>
            The exact solids in KashForge are computed by Open CASCADE Technology (OCCT), © OPEN CASCADE SAS, used under the GNU Lesser General Public
            License version 2.1 with the Open CASCADE exception.
          </p>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              Licence text: <Out href="/licenses/occt-lgpl-2.1.txt">GNU LGPL 2.1</Out> and the <Out href="/licenses/occt-lgpl-exception.txt">Open CASCADE exception</Out>.
            </li>
            <li>
              It reaches this page as replicad-opencascadejs 1.2.1, built with opencascade.js 3.1.0. Source and build recipe:{' '}
              <Out href={`https://github.com/sgenoud/replicad/tree/${REPLICAD_COMMIT}/packages/replicad-opencascadejs`}>replicad v1.2.1</Out>; OCCT source:{' '}
              <Out href="https://github.com/Open-Cascade-SAS/OCCT">github.com/Open-Cascade-SAS/OCCT</Out>.
            </li>
            <li>
              The library is loaded as a separate file
              {wasmUrl ? (
                <>
                  {' '}
                  (<Out href={wasmUrl}>replicad_single.wasm</Out>, 22.9 MB)
                </>
              ) : null}
              . You may build a modified version from the same source and run KashForge with it in its place.
            </li>
          </ul>
        </section>

        <section className="space-y-1">
          <h3 className="font-semibold">Replicad 1.2.1</h3>
          <p>
            The modelling layer over OCCT, © 2023 QuaroTech Sàrl, used under the <Out href="/licenses/replicad-mit.txt">MIT licence</Out>.
          </p>
        </section>
      </div>
    </div>
  );
}
