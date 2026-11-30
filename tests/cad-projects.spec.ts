/**
 * KashForge's saved projects without a network: what is sent to the
 * database, how each refusal reads, and when the model counts as having
 * unsaved changes. The database's own rules are tested in
 * supabase/tests/99i_kashforge_projects.sql. Pure: no browser.
 * Run: npx playwright test tests/cad-projects.spec.ts
 */
import { expect, test } from '@playwright/test';

import { createDocument } from '@/features/cad/documents/document';
import { FAIL_MESSAGES, Projects, type DbError, type ProjectsBackend } from '@/features/cad/persistence/projects';
import { BLANK_CLOUD, createCadStore, hasUnsavedChanges, modelKey } from '@/features/cad/state/store';

function fake(replies: { rpc?: { data: unknown; error: DbError | null }; select?: { data: Record<string, unknown>[] | null; error: DbError | null } }) {
  const calls: { kind: string; args: unknown[] }[] = [];
  const backend: ProjectsBackend = {
    rpc: async (...args) => {
      calls.push({ kind: 'rpc', args });
      return replies.rpc ?? { data: null, error: null };
    },
    select: async (...args) => {
      calls.push({ kind: 'select', args });
      return replies.select ?? { data: [], error: null };
    },
  };
  return { projects: new Projects(backend), calls };
}

test('a save sends the whole project file, the revision it was made from, and whether it is an autosave', async () => {
  const doc = createDocument('Chamber A', [], new Date('2026-11-30T10:00:00Z'));
  const { projects, calls } = fake({ rpc: { data: { id: 'p1', revision: 4 }, error: null } });
  expect(await projects.save({ id: 'p1', baseRevision: 3, doc, auto: true })).toEqual({ ok: true, id: 'p1', revision: 4 });
  expect(calls).toEqual([{ kind: 'rpc', args: ['kr_cad_save', { p_project: 'p1', p_base: 3, p_name: 'Chamber A', p_document: doc, p_label: null, p_auto: true }] }]);
});

test('every refusal is said in words, with what to do', async () => {
  const doc = createDocument('X');
  const refused = async (error: DbError) => (await fake({ rpc: { data: null, error } }).projects.save({ id: 'p1', baseRevision: 1, doc, auto: false }));
  expect(await refused({ message: 'KF_STALE' })).toEqual({ ok: false, code: 'STALE', message: FAIL_MESSAGES.STALE });
  expect(await refused({ message: 'KF_NOT_FOUND' })).toMatchObject({ code: 'NOT_FOUND' });
  expect(await refused({ message: 'KF_TOO_MANY' })).toMatchObject({ code: 'TOO_MANY' });
  expect(await refused({ message: 'KF_SIGN_IN' })).toMatchObject({ code: 'SIGN_IN' });
  expect(await refused({ message: 'KF_INVALID' })).toMatchObject({ code: 'INVALID' });
  // The database has not had the KashForge migration run.
  expect(await refused({ code: 'PGRST202', message: 'Could not find the function public.kr_cad_save' })).toMatchObject({ code: 'SETUP' });
  expect(await refused({ message: 'TypeError: Failed to fetch' })).toMatchObject({ code: 'OFFLINE' });
  expect(await refused({ message: 'something odd' })).toMatchObject({ code: 'OTHER' });
  expect(FAIL_MESSAGES.STALE).toMatch(/not saved over/);
});

test('lists, opens and versions read only what row-level security returns', async () => {
  const { projects, calls } = fake({ select: { data: [{ id: 'p1', name: 'Chamber A', revision: 2, updated_at: '2026-11-30T10:00:00Z' }], error: null } });
  expect(await projects.list()).toEqual({ ok: true, projects: [{ id: 'p1', name: 'Chamber A', revision: 2, updatedAt: '2026-11-30T10:00:00Z' }] });
  expect(calls[0].args).toEqual(['cad_projects', 'id,name,revision,updated_at', null, { column: 'updated_at', ascending: false }, 200]);

  const none = fake({ select: { data: [], error: null } });
  expect(await none.projects.load('gone')).toEqual({ ok: false, code: 'NOT_FOUND', message: FAIL_MESSAGES.NOT_FOUND });

  const versions = fake({ select: { data: [{ id: 'v2', revision: 2, label: 'Autosave', auto: true, created_at: 't' }], error: null } });
  expect(await versions.projects.versions('p1')).toEqual({ ok: true, versions: [{ id: 'v2', revision: 2, label: 'Autosave', auto: true, createdAt: 't' }] });
  expect(versions.calls[0].args.slice(0, 3)).toEqual(['cad_versions', 'id,revision,label,auto,created_at', { column: 'project_id', value: 'p1' }]);
});

test('unsaved changes: an empty new project has none; any change since the last save or open does', () => {
  const store = createCadStore();
  expect(hasUnsavedChanges(store.getState())).toBe(false);
  store.getState().startDraft('box');
  store.getState().commitDraft();
  expect(hasUnsavedChanges(store.getState())).toBe(true);
  // Saved: nothing to save.
  store.getState().setCloud({ id: 'p1', revision: 1, savedKey: modelKey(store.getState()), phase: 'saved' });
  expect(hasUnsavedChanges(store.getState())).toBe(false);
  // Renaming the project is a change; hiding a solid is one too; selecting is not.
  store.getState().renameProject('Chamber A');
  expect(hasUnsavedChanges(store.getState())).toBe(true);
  store.getState().setCloud({ savedKey: modelKey(store.getState()) });
  store.getState().select({ kind: 'feature', id: store.getState().features[0].id });
  expect(hasUnsavedChanges(store.getState())).toBe(false);
  store.getState().setFeatureVisible(store.getState().features[0].id, false);
  expect(hasUnsavedChanges(store.getState())).toBe(true);
  // A new project is not the saved one: the next save makes a new project.
  store.getState().newProject();
  expect(store.getState().cloud).toEqual(BLANK_CLOUD);
});
