'use client';

import { ChevronDown, ChevronRight, Loader2, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { parseDocument } from '@/features/cad/documents/document';
import { useCloud } from '@/features/cad/persistence/CloudProvider';
import type { ProjectSummary, VersionSummary } from '@/features/cad/persistence/projects';
import { useCad, useCadStoreApi } from '@/features/cad/state/CadStoreProvider';
import { BLANK_CLOUD, hasUnsavedChanges } from '@/features/cad/state/store';

const SIGN_IN_HREF = `/login?next=${encodeURIComponent('/studio/cad')}`;

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function Versions({ project, onOpened }: { project: ProjectSummary; onOpened: () => void }) {
  const cloud = useCloud();
  const [versions, setVersions] = useState<VersionSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void cloud.versions(project.id).then((r) => {
      if (!live) return;
      if (r.ok) setVersions(r.versions);
      else setError(r.message);
    });
    return () => {
      live = false;
    };
  }, [cloud, project.id]);
  if (error) return <p className="px-2 py-1 text-xs text-red-700">{error}</p>;
  if (!versions) return <p className="px-2 py-1 text-xs text-ink-soft">Loading versions…</p>;
  return (
    <ul aria-label={`Versions of ${project.name}`} className="space-y-0.5 py-1 pl-6">
      {versions.map((v) => (
        <li key={v.id} className="flex items-center justify-between gap-2 text-xs">
          <span>
            <span className="font-mono tabular-nums">r{v.revision}</span> · {v.label} · <span className="text-ink-soft">{when(v.createdAt)}</span>
          </span>
          <button
            type="button"
            onClick={async () => {
              const r = await cloud.openVersion(project.id, v);
              if (r.ok) onOpened();
              else setError(r.message);
            }}
            className="rounded border border-forest-line px-1.5 py-px font-medium hover:bg-forest-soft"
          >
            {v.revision === project.revision ? 'Open' : 'Open this version'}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Open a .kashforge.json file from this device: checked, upgraded if older, and opened as a new, unsaved project. */
function OpenFromDevice({ replaceOk, onOpened }: { replaceOk: () => boolean; onOpened: () => void }) {
  const api = useCadStoreApi();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-1 border-t border-forest-line pt-3">
      <label className="inline-flex cursor-pointer items-center rounded-md border border-forest-line px-2.5 py-1 text-xs font-medium hover:bg-forest-soft">
        Open a project file from this device…
        <input
          type="file"
          accept=".json,application/json"
          className="sr-only"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            if (file.size > 2 * 1024 * 1024) return setError('That file is larger than 2 MB, the most a KashForge project holds.');
            const parsed = parseDocument(await file.text());
            if (!parsed.ok) return setError(parsed.error);
            if (!replaceOk()) return;
            api.getState().loadDocument(parsed.doc);
            // A file is not a project in the account: the next save makes a new one.
            api.getState().setCloud({ ...BLANK_CLOUD });
            onOpened();
          }}
        />
      </label>
      {error && (
        <p role="alert" className="text-xs text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}

/** The person's saved projects: open one, see and open its earlier versions, or delete it. */
export function ProjectsDialog() {
  const api = useCadStoreApi();
  const cloud = useCloud();
  const currentId = useCad((s) => s.cloud.id);
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => closeRef.current?.focus(), []);
  const close = () => api.getState().setProjectsOpen(false);

  useEffect(() => {
    if (!cloud.available || !cloud.signedIn) return;
    let live = true;
    void cloud.list().then((r) => {
      if (!live) return;
      if (r.ok) setProjects(r.projects);
      else setError(r.message);
    });
    return () => {
      live = false;
    };
  }, [cloud]);

  /** Opening another project replaces the model: say so when there are changes the account does not have. */
  const replaceOk = () => !hasUnsavedChanges(api.getState()) || window.confirm('This project has changes that are not saved to your account. Open another anyway? Its changes will be lost.');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/30 p-4" onClick={close}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="cad-projects-title"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[85dvh] w-full max-w-lg space-y-3 overflow-y-auto rounded-lg bg-white p-5 text-sm text-ink shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4">
          <h2 id="cad-projects-title" className="text-base font-semibold">
            Your projects
          </h2>
          <button ref={closeRef} type="button" onClick={close} aria-label="Close" className="rounded p-1 text-ink-soft hover:bg-forest-soft hover:text-ink">
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        {!cloud.available ? (
          <p>Saved projects live in your Kashroot account, and this copy of the site is not connected to Kashroot&rsquo;s database. Your work stays in this tab until you close it.</p>
        ) : cloud.signedIn === null ? (
          <p className="flex items-center gap-2 text-ink-soft">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Checking your sign-in…
          </p>
        ) : !cloud.signedIn ? (
          <p>
            Projects are saved to your Kashroot account.{' '}
            <a href={SIGN_IN_HREF} className="font-semibold text-forest underline">
              Sign in
            </a>{' '}
            to open yours; you come back here afterwards.
          </p>
        ) : error ? (
          <p role="alert" className="text-red-700">
            {error}
          </p>
        ) : !projects ? (
          <p className="flex items-center gap-2 text-ink-soft">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading your projects…
          </p>
        ) : projects.length === 0 ? (
          <p className="text-ink-soft">No saved projects yet. Save this one (Ctrl+S) and it appears here.</p>
        ) : (
          <ul aria-label="Saved projects" className="divide-y divide-forest-line/60">
            {projects.map((p) => (
              <li key={p.id} className="py-1.5">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setExpanded(expanded === p.id ? null : p.id)}
                    aria-label={`${expanded === p.id ? 'Hide' : 'Show'} versions of ${p.name}`}
                    aria-expanded={expanded === p.id}
                    className="rounded p-0.5 text-ink-soft hover:bg-forest-soft"
                  >
                    {expanded === p.id ? <ChevronDown className="h-4 w-4" aria-hidden /> : <ChevronRight className="h-4 w-4" aria-hidden />}
                  </button>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">
                      {p.name}
                      {p.id === currentId && <span className="ml-1.5 text-xs font-normal text-ink-soft">(open now)</span>}
                    </p>
                    <p className="text-xs text-ink-soft">
                      Revision {p.revision} · saved {when(p.updatedAt)}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      if (!replaceOk()) return;
                      setBusy(true);
                      const r = await cloud.open(p.id);
                      setBusy(false);
                      if (r.ok) close();
                      else setError(r.message);
                    }}
                    className="rounded-md bg-forest px-2.5 py-1 text-xs font-semibold text-white hover:bg-forest-deep disabled:opacity-50"
                  >
                    Open
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={`Delete ${p.name}`}
                    onClick={async () => {
                      if (!window.confirm(`Delete “${p.name}” and all its versions from your account? This cannot be undone.`)) return;
                      setBusy(true);
                      const r = await cloud.remove(p.id);
                      setBusy(false);
                      if (r.ok) setProjects((list) => (list ?? []).filter((x) => x.id !== p.id));
                      else setError(r.message);
                    }}
                    className="rounded p-1 text-ink-soft hover:bg-red-50 hover:text-red-700 disabled:opacity-50"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </button>
                </div>
                {expanded === p.id && (
                  <Versions
                    project={p}
                    onOpened={() => {
                      close();
                    }}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
        <OpenFromDevice replaceOk={replaceOk} onOpened={close} />
      </div>
    </div>
  );
}

/** The save state, for the status bar. */
export function SaveStatus() {
  const cloud = useCad((s) => s.cloud);
  const features = useCad((s) => s.features);
  const projectName = useCad((s) => s.projectName);
  // Worked out when the model or the save changes, not on every pointer move.
  const dirty = useMemo(() => hasUnsavedChanges({ features, projectName, cloud }), [features, projectName, cloud]);
  const text =
    cloud.phase === 'saving'
      ? 'Saving…'
      : cloud.failure
        ? 'Not saved'
        : cloud.id === null
          ? dirty
            ? 'Not saved to your account'
            : 'New project'
          : dirty
            ? `Unsaved changes · revision ${cloud.revision}`
            : `Saved · revision ${cloud.revision}`;
  return (
    <span data-testid="cad-save-status" className={cloud.failure ? 'text-red-700' : undefined}>
      {text}
    </span>
  );
}

/** When a save could not happen: why, in words, and the way on. */
export function SaveProblem() {
  const api = useCadStoreApi();
  const cloud = useCloud();
  const failure = useCad((s) => s.cloud.failure);
  const id = useCad((s) => s.cloud.id);
  if (!failure) return null;
  const dismiss = () => api.getState().setCloud({ failure: null, phase: 'idle' });
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-red-200 bg-red-50 px-3 py-1.5 text-xs text-red-800">
      <span className="min-w-0 flex-1">{failure.message}</span>
      {failure.code === 'SIGN_IN' && (
        <a href={SIGN_IN_HREF} className="font-semibold underline">
          Sign in
        </a>
      )}
      {failure.code === 'STALE' && id && (
        <button type="button" onClick={() => api.getState().setProjectsOpen(true)} className="font-semibold underline">
          Open the latest
        </button>
      )}
      {(failure.code === 'STALE' || failure.code === 'NOT_FOUND') && (
        <button
          type="button"
          onClick={() => {
            dismiss();
            void cloud.save({ asNew: true });
          }}
          className="font-semibold underline"
        >
          Save as a new project
        </button>
      )}
      <button type="button" onClick={dismiss} aria-label="Dismiss" className="rounded p-0.5 hover:bg-red-100">
        <X className="h-3.5 w-3.5" aria-hidden />
      </button>
    </div>
  );
}

/** Unsaved work found on this device from an earlier visit: restore it, or discard it. */
export function LocalCopyOffer() {
  const cloud = useCloud();
  const copy = cloud.localCopy;
  if (!copy) return null;
  const n = copy.doc.features.length;
  return (
    <section aria-label="Unsaved work on this device" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900">
      <span className="min-w-0 flex-1">
        Unsaved work was found on this device: &ldquo;{copy.doc.name}&rdquo;, {n} feature{n === 1 ? '' : 's'}
        {copy.meta.at ? `, from ${when(copy.meta.at)}` : ''}. Restore it, or discard it to start keeping a copy of what you do now.
      </span>
      <button type="button" onClick={cloud.restoreLocalCopy} className="font-semibold underline">
        Restore it
      </button>
      <button type="button" onClick={cloud.discardLocalCopy} className="font-semibold underline">
        Discard it
      </button>
    </section>
  );
}
