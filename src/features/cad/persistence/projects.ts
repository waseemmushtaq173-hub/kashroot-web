/**
 * KashForge's saved projects in the person's Kashroot account: the
 * cad_projects and cad_versions tables (supabase/migrations/
 * 20261203000000_kashforge_projects.sql). Reads go through row-level
 * security, so a person only ever sees their own; every write goes through
 * the kr_cad_save and kr_cad_delete functions, which keep a version of
 * every save and refuse a save made from an older revision.
 *
 * Talks to the database through a small backend interface, so the rules
 * here are tested without a network (tests/cad-projects.spec.ts).
 */
import type { SupabaseClient } from '@supabase/supabase-js';

import type { CadDocument } from '@/features/cad/documents/document';

export interface DbError {
  message?: string;
  code?: string;
}

type Result<T> = { data: T | null; error: DbError | null };

export interface ProjectsBackend {
  rpc(fn: 'kr_cad_save' | 'kr_cad_delete', args: Record<string, unknown>): Promise<Result<unknown>>;
  select(table: 'cad_projects' | 'cad_versions', columns: string, where: { column: string; value: string } | null, order: { column: string; ascending: boolean }, limit: number): Promise<Result<Record<string, unknown>[]>>;
}

export function supabaseBackend(client: SupabaseClient): ProjectsBackend {
  return {
    rpc: async (fn, args) => {
      const { data, error } = await client.rpc(fn, args);
      return { data, error };
    },
    select: async (table, columns, where, order, limit) => {
      let q = client.from(table).select(columns);
      if (where) q = q.eq(where.column, where.value);
      const { data, error } = await q.order(order.column, { ascending: order.ascending }).limit(limit);
      return { data: (data as unknown as Record<string, unknown>[] | null) ?? null, error };
    },
  };
}

export interface ProjectSummary {
  id: string;
  name: string;
  revision: number;
  updatedAt: string;
}

export interface VersionSummary {
  id: string;
  revision: number;
  label: string;
  auto: boolean;
  createdAt: string;
}

export type FailCode = 'UNAVAILABLE' | 'SIGN_IN' | 'STALE' | 'NOT_FOUND' | 'TOO_MANY' | 'INVALID' | 'SETUP' | 'OFFLINE' | 'OTHER';
export type Failure = { ok: false; code: FailCode; message: string };
export type Outcome<T> = ({ ok: true } & T) | Failure;

/** What each refusal means to the person, and what to do about it. */
export const FAIL_MESSAGES: Record<FailCode, string> = {
  UNAVAILABLE: 'Saving needs Kashroot\u2019s database, which this copy of the site is not connected to. Your work stays in this tab until you close it.',
  SIGN_IN: 'Sign in to save projects to your Kashroot account.',
  STALE: 'This project was saved somewhere else since you opened it (another tab or device), so it was not saved over. Open it again to get the latest, or save yours as a new project.',
  NOT_FOUND: 'This project is no longer in your account (it may have been deleted). Save it as a new project.',
  TOO_MANY: 'You already have 200 saved projects. Delete one you no longer need, then save again.',
  INVALID: 'This project could not be saved: it needs a name, and its file must be under 2 MB.',
  SETUP: 'Saving projects is not set up on this site yet: its database needs the KashForge update (supabase/migrations/20261203000000_kashforge_projects.sql).',
  OFFLINE: 'Could not reach Kashroot to save. Your work is still here in this tab; try again when you are online.',
  OTHER: 'The project could not be saved. Your work is still here in this tab; please try again.',
};

/** The database's refusal, as one of KashForge's own. A missing table or function means the migration has not been run. */
export function failureOf(error: DbError | null | undefined): Failure {
  const m = error?.message ?? '';
  const code: FailCode = /KF_SIGN_IN/.test(m)
    ? 'SIGN_IN'
    : /KF_STALE/.test(m)
      ? 'STALE'
      : /KF_NOT_FOUND/.test(m)
        ? 'NOT_FOUND'
        : /KF_TOO_MANY/.test(m)
          ? 'TOO_MANY'
          : /KF_INVALID/.test(m)
            ? 'INVALID'
            : // The same signs of a missing table or function that lib/db/client.ts's isSetupMissing reads.
              ['PGRST202', 'PGRST204', 'PGRST205', '42P01', '42703', '42883'].includes(error?.code ?? '') || /schema cache|does not exist|Could not find the (function|table)/i.test(m)
              ? 'SETUP'
              : /Failed to fetch|NetworkError|network|fetch failed|Load failed/i.test(m)
                ? 'OFFLINE'
                : /JWT|not authenticated|permission denied/i.test(m)
                  ? 'SIGN_IN'
                  : 'OTHER';
  return { ok: false, code, message: FAIL_MESSAGES[code] };
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' ? v : Number(v));

export class Projects {
  constructor(private readonly backend: ProjectsBackend) {}

  async list(): Promise<Outcome<{ projects: ProjectSummary[] }>> {
    const { data, error } = await this.backend.select('cad_projects', 'id,name,revision,updated_at', null, { column: 'updated_at', ascending: false }, 200);
    if (error) return failureOf(error);
    return { ok: true, projects: (data ?? []).map((r) => ({ id: str(r.id), name: str(r.name), revision: num(r.revision), updatedAt: str(r.updated_at) })) };
  }

  /** The project as last saved: its file as text (for parseDocument, which checks and migrates it) and its revision. */
  async load(id: string): Promise<Outcome<{ text: string; revision: number; name: string }>> {
    const { data, error } = await this.backend.select('cad_projects', 'id,name,revision,document', { column: 'id', value: id }, { column: 'updated_at', ascending: false }, 1);
    if (error) return failureOf(error);
    const row = data?.[0];
    if (!row) return { ok: false, code: 'NOT_FOUND', message: FAIL_MESSAGES.NOT_FOUND };
    return { ok: true, text: JSON.stringify(row.document), revision: num(row.revision), name: str(row.name) };
  }

  async versions(projectId: string): Promise<Outcome<{ versions: VersionSummary[] }>> {
    const { data, error } = await this.backend.select('cad_versions', 'id,revision,label,auto,created_at', { column: 'project_id', value: projectId }, { column: 'revision', ascending: false }, 200);
    if (error) return failureOf(error);
    return {
      ok: true,
      versions: (data ?? []).map((r) => ({ id: str(r.id), revision: num(r.revision), label: str(r.label), auto: r.auto === true, createdAt: str(r.created_at) })),
    };
  }

  async loadVersion(versionId: string): Promise<Outcome<{ text: string; revision: number }>> {
    const { data, error } = await this.backend.select('cad_versions', 'id,revision,document', { column: 'id', value: versionId }, { column: 'revision', ascending: false }, 1);
    if (error) return failureOf(error);
    const row = data?.[0];
    if (!row) return { ok: false, code: 'NOT_FOUND', message: 'That version is no longer kept.' };
    return { ok: true, text: JSON.stringify(row.document), revision: num(row.revision) };
  }

  /**
   * Save the project: a new one when `id` is null, else the next revision of
   * `id` made from `baseRevision`. The database refuses a save made from an
   * older revision (STALE) and writes nothing.
   */
  async save(args: { id: string | null; baseRevision: number | null; doc: CadDocument; label?: string; auto: boolean }): Promise<Outcome<{ id: string; revision: number }>> {
    const { data, error } = await this.backend.rpc('kr_cad_save', {
      p_project: args.id,
      p_base: args.baseRevision,
      p_name: args.doc.name,
      p_document: args.doc,
      p_label: args.label ?? null,
      p_auto: args.auto,
    });
    if (error) return failureOf(error);
    const r = (data ?? {}) as Record<string, unknown>;
    if (!str(r.id) || !Number.isInteger(num(r.revision))) return { ok: false, code: 'OTHER', message: FAIL_MESSAGES.OTHER };
    return { ok: true, id: str(r.id), revision: num(r.revision) };
  }

  async remove(id: string): Promise<Outcome<{ removed: boolean }>> {
    const { data, error } = await this.backend.rpc('kr_cad_delete', { p_project: id });
    if (error) return failureOf(error);
    return { ok: true, removed: data === true };
  }
}
