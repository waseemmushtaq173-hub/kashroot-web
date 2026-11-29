/**
 * The KashForge project file: a versioned JSON document that holds the
 * whole parametric model.
 *
 * It stores features and their parameters, never meshes: opening a file
 * rebuilds every solid from its features. Loading checks everything first,
 * and an older file is upgraded step by step through MIGRATIONS. A file
 * from a newer KashForge is refused with a clear message rather than
 * half-read.
 */
import { z } from 'zod';

import { FeatureSchema, MAX_FEATURES, type Feature } from '@/features/cad/documents/features';
import { validateGraph } from '@/features/cad/documents/graph';

export const DOCUMENT_FORMAT = 'kashforge';
export const SCHEMA_VERSION = 1;
export const MAX_PROJECT_NAME = 120;
export const DEFAULT_PROJECT_NAME = 'Untitled project';

export const DocumentSchema = z.strictObject({
  format: z.literal(DOCUMENT_FORMAT),
  schemaVersion: z.literal(SCHEMA_VERSION),
  name: z.string().trim().min(1).max(MAX_PROJECT_NAME),
  units: z.literal('mm'),
  upAxis: z.literal('Z'),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  features: z.array(FeatureSchema).max(MAX_FEATURES),
});

export type CadDocument = z.infer<typeof DocumentSchema>;

/** Upgrades a raw document from one schema version to the next. Keyed by the version it upgrades from. */
export type Migration = (raw: Record<string, unknown>) => Record<string, unknown>;

/** Schema 1 is the first, so there is nothing to upgrade yet. Add `1: (raw) => …` when schema 2 arrives. */
export const MIGRATIONS: Readonly<Record<number, Migration>> = {};

export function createDocument(name: string = DEFAULT_PROJECT_NAME, features: Feature[] = [], now: Date = new Date()): CadDocument {
  const stamp = now.toISOString();
  return { format: DOCUMENT_FORMAT, schemaVersion: SCHEMA_VERSION, name, units: 'mm', upAxis: 'Z', createdAt: stamp, updatedAt: stamp, features };
}

export function serializeDocument(doc: CadDocument): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

export type DocumentResult = { ok: true; doc: CadDocument; migratedFrom?: number } | { ok: false; error: string };

/** Read a project file's text. Everything is checked before anything is used. */
export function parseDocument(text: string, migrations: Readonly<Record<number, Migration>> = MIGRATIONS): DocumentResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'This is not a KashForge project file: it is not valid JSON.' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || (raw as { format?: unknown }).format !== DOCUMENT_FORMAT) {
    return { ok: false, error: 'This is not a KashForge project file.' };
  }
  let doc = raw as Record<string, unknown>;
  const version = doc.schemaVersion;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) {
    return { ok: false, error: 'This project file has no valid schema version.' };
  }
  if (version > SCHEMA_VERSION) {
    return { ok: false, error: `This project was saved by a newer version of KashForge (file schema ${version}, this app reads up to ${SCHEMA_VERSION}). Update KashForge to open it.` };
  }
  for (let v = version; v < SCHEMA_VERSION; v++) {
    const step = migrations[v];
    if (!step) return { ok: false, error: `KashForge cannot upgrade project files from schema ${v}.` };
    doc = { ...step(doc), schemaVersion: v + 1 };
  }

  const parsed = DocumentSchema.safeParse(doc);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? ` (at ${issue.path.join('.')})` : '';
    return { ok: false, error: `This project file is damaged or incomplete${where}: ${issue?.message ?? 'unknown problem'}.` };
  }
  const graph = validateGraph(parsed.data.features);
  if (!graph.ok) return { ok: false, error: `This project file's model is inconsistent: ${graph.error}` };
  return version < SCHEMA_VERSION ? { ok: true, doc: parsed.data, migratedFrom: version } : { ok: true, doc: parsed.data };
}
