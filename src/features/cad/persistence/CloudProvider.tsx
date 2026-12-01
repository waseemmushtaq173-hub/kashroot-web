'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { parseDocument } from '@/features/cad/documents/document';
import { browserStorage, clearLocalCopy, LOCAL_COPY_MS, readLocalCopy, writeLocalCopy, type LocalCopy } from '@/features/cad/persistence/localCopy';
import { FAIL_MESSAGES, Projects, supabaseBackend, type Failure, type Outcome, type ProjectSummary, type VersionSummary } from '@/features/cad/persistence/projects';
import { useCadStoreApi } from '@/features/cad/state/CadStoreProvider';
import { BLANK_CLOUD, hasUnsavedChanges, modelKey } from '@/features/cad/state/store';
import { useSignedIn } from '@/lib/auth/session';
import { supabase, supabaseConfigured } from '@/lib/supabase';

/** Saved this long after the last change, while the project is in the account. */
export const AUTOSAVE_MS = 4000;

export interface CloudApi {
  /** False when this copy of the site has no database to save to. */
  available: boolean;
  /** Null while checking. */
  signedIn: boolean | null;
  /** Save now. `asNew`: as a new project, leaving the one it came from as it was. */
  save: (options?: { asNew?: boolean }) => Promise<void>;
  list: () => Promise<Outcome<{ projects: ProjectSummary[] }>>;
  open: (id: string) => Promise<Outcome<object>>;
  versions: (projectId: string) => Promise<Outcome<{ versions: VersionSummary[] }>>;
  /** Open an earlier version into the workspace; the next save makes it the newest revision. */
  openVersion: (projectId: string, version: VersionSummary) => Promise<Outcome<object>>;
  remove: (id: string) => Promise<Outcome<{ removed: boolean }>>;
  /** Unsaved work found on this device when the page opened, until restored or discarded. */
  localCopy: LocalCopy | null;
  restoreLocalCopy: () => void;
  discardLocalCopy: () => void;
}

const CloudContext = createContext<CloudApi | null>(null);

const fail = (code: Failure['code']): Failure => ({ ok: false, code, message: FAIL_MESSAGES[code] });

/** Puts the saved project's id in the address, so a reload or a bookmark opens it again. */
function rememberInAddress(id: string | null) {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set('project', id);
  else url.searchParams.delete('project');
  window.history.replaceState(window.history.state, '', url);
}

/**
 * Saving and opening projects in the person's Kashroot account, for the
 * workspace: Save, Save as new, Open, earlier versions, and autosave a few
 * seconds after a change once the project is in the account. Nothing is
 * saved without someone signed in, and a save made from an older revision
 * is refused by the database, never written over.
 */
export function CloudProvider({ children }: { children: ReactNode }) {
  const api = useCadStoreApi();
  const signedIn = useSignedIn();
  const projects = useMemo(() => new Projects(supabaseBackend(supabase)), []);
  const saving = useRef<Promise<void> | null>(null);
  const again = useRef(false);

  // Unsaved work left on this device by an earlier visit (a reload, a crash, a closed tab).
  const [localCopy, setLocalCopy] = useState<LocalCopy | null>(() => {
    const copy = readLocalCopy(browserStorage());
    return copy && copy.doc.features.length > 0 ? copy : null;
  });
  const offering = useRef(localCopy !== null);
  useEffect(() => {
    offering.current = localCopy !== null;
  }, [localCopy]);

  const save = useCallback(
    async (options: { asNew?: boolean; auto?: boolean } = {}) => {
      const s = api.getState();
      if (!supabaseConfigured) return s.setCloud({ phase: 'error', failure: fail('UNAVAILABLE') });
      if (!signedIn) return s.setCloud({ phase: 'error', failure: fail('SIGN_IN') });
      // One save at a time; a change made meanwhile is saved right after.
      if (saving.current) {
        again.current = true;
        return saving.current;
      }
      const runOnce = async (auto: boolean, asNewOnly: boolean) => {
        const state = api.getState();
        const { cloud } = state;
        const asNew = asNewOnly || cloud.id === null;
        const key = modelKey(state);
        state.setCloud({ phase: 'saving' });
        const result = await projects.save({
          id: asNew ? null : cloud.id,
          baseRevision: asNew ? null : cloud.revision,
          doc: state.toDocument(),
          label: cloud.nextLabel ?? (asNewOnly && cloud.id ? 'Saved as a new project' : undefined),
          auto,
        });
        if (result.ok) {
          api.getState().setCloud({ id: result.id, revision: result.revision, savedKey: key, phase: 'saved', failure: null, savedAt: new Date().toISOString(), nextLabel: null });
          rememberInAddress(result.id);
        } else {
          api.getState().setCloud({ phase: 'error', failure: result });
        }
      };
      saving.current = (async () => {
        await runOnce(Boolean(options.auto), Boolean(options.asNew));
        // Changes made while it saved are saved next, unless something went wrong.
        while (again.current) {
          again.current = false;
          const now = api.getState();
          if (!hasUnsavedChanges(now) || now.cloud.failure !== null) break;
          await runOnce(true, false);
        }
      })().finally(() => {
        saving.current = null;
      });
      return saving.current;
    },
    [api, projects, signedIn],
  );

  const open = useCallback(
    async (id: string): Promise<Outcome<object>> => {
      if (!supabaseConfigured) return fail('UNAVAILABLE');
      const loaded = await projects.load(id);
      if (!loaded.ok) return loaded;
      const parsed = parseDocument(loaded.text);
      if (!parsed.ok) return { ok: false, code: 'OTHER', message: parsed.error };
      const s = api.getState();
      s.loadDocument(parsed.doc);
      const after = api.getState();
      after.setCloud({ ...BLANK_CLOUD, id, revision: loaded.revision, savedKey: modelKey(after), phase: 'saved' });
      rememberInAddress(id);
      return { ok: true };
    },
    [api, projects],
  );

  const openVersion = useCallback(
    async (projectId: string, version: VersionSummary): Promise<Outcome<object>> => {
      // The newest revision first: an earlier version is saved on top of it, never instead of it.
      const latest = await projects.load(projectId);
      if (!latest.ok) return latest;
      const loaded = await projects.loadVersion(version.id);
      if (!loaded.ok) return loaded;
      const parsed = parseDocument(loaded.text);
      if (!parsed.ok) return { ok: false, code: 'OTHER', message: parsed.error };
      api.getState().loadDocument(parsed.doc);
      const isLatest = version.revision === latest.revision;
      api.getState().setCloud({
        ...BLANK_CLOUD,
        id: projectId,
        revision: latest.revision,
        // The newest revision is what is saved; an earlier one is a change to save.
        savedKey: isLatest ? modelKey(api.getState()) : null,
        phase: isLatest ? 'saved' : 'idle',
        nextLabel: isLatest ? null : `Restored revision ${version.revision}`,
      });
      rememberInAddress(projectId);
      return { ok: true };
    },
    [api, projects],
  );

  // Autosave: a few seconds after the last change, once the project is in the account and nothing has gone wrong.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = api.subscribe((s, prev) => {
      if (s.features === prev.features && s.projectName === prev.projectName) return;
      if (timer) clearTimeout(timer);
      if (!s.cloud.id || !signedIn || s.cloud.failure) return;
      timer = setTimeout(() => {
        if (hasUnsavedChanges(api.getState())) void save({ auto: true });
      }, AUTOSAVE_MS);
    });
    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, [api, save, signedIn]);

  // A saved project's address opens it again.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !signedIn || !supabaseConfigured) return;
    const id = new URL(window.location.href).searchParams.get('project');
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return;
    opened.current = true;
    void open(id).then((r) => {
      if (!r.ok) api.getState().setCloud({ phase: 'error', failure: r });
    });
  }, [api, open, signedIn]);

  // Keep a copy on this device while there are unsaved changes; none once the account has everything.
  // While earlier unsaved work is being offered, it is not written over until restored or discarded.
  useEffect(() => {
    const storage = browserStorage();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const keep = () => {
      if (offering.current) return;
      const s = api.getState();
      if (hasUnsavedChanges(s)) writeLocalCopy(storage, s.toDocument(), { at: new Date().toISOString(), projectId: s.cloud.id, revision: s.cloud.revision });
      else clearLocalCopy(storage);
    };
    const unsubscribe = api.subscribe((s, prev) => {
      if (s.features === prev.features && s.projectName === prev.projectName && s.cloud === prev.cloud) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(keep, LOCAL_COPY_MS);
    });
    // Closing or reloading the tab: write it now rather than after the wait.
    const now = () => keep();
    window.addEventListener('pagehide', now);
    return () => {
      unsubscribe();
      window.removeEventListener('pagehide', now);
      if (timer) clearTimeout(timer);
    };
  }, [api]);

  const restoreLocalCopy = useCallback(() => {
    if (!localCopy) return;
    const s = api.getState();
    s.loadDocument(localCopy.doc);
    // Unsaved: saving it goes onto the project it came from, made from the revision it was made from (a newer save there is not written over).
    api.getState().setCloud({ ...BLANK_CLOUD, id: localCopy.meta.projectId, revision: localCopy.meta.revision });
    if (localCopy.meta.projectId) rememberInAddress(localCopy.meta.projectId);
    setLocalCopy(null);
  }, [api, localCopy]);

  const discardLocalCopy = useCallback(() => {
    clearLocalCopy(browserStorage());
    setLocalCopy(null);
  }, []);

  // Leaving with changes the account does not have: the browser asks first.
  useEffect(() => {
    const onLeave = (e: BeforeUnloadEvent) => {
      if (!hasUnsavedChanges(api.getState())) return;
      e.preventDefault();
    };
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, [api]);

  const value = useMemo<CloudApi>(
    () => ({
      available: supabaseConfigured,
      signedIn,
      save: (options) => save({ asNew: options?.asNew }),
      list: () => (supabaseConfigured ? projects.list() : Promise.resolve(fail('UNAVAILABLE'))),
      open,
      versions: (projectId) => projects.versions(projectId),
      openVersion,
      remove: async (id) => {
        const r = await projects.remove(id);
        // Deleting the project that is open: the work stays, unsaved, and the next save makes it anew.
        if (r.ok && api.getState().cloud.id === id) {
          api.getState().setCloud({ ...BLANK_CLOUD });
          rememberInAddress(null);
        }
        return r;
      },
      localCopy,
      restoreLocalCopy,
      discardLocalCopy,
    }),
    [api, discardLocalCopy, localCopy, open, openVersion, projects, restoreLocalCopy, save, signedIn],
  );
  return <CloudContext.Provider value={value}>{children}</CloudContext.Provider>;
}

export function useCloud(): CloudApi {
  const value = useContext(CloudContext);
  if (!value) throw new Error('useCloud must be used inside <CloudProvider>.');
  return value;
}
