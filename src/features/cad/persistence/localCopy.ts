/**
 * A copy of the model on this device, so a reload, a crash or a closed tab
 * does not lose work that is not saved to the account (or cannot be: signed
 * out, or a site with no database). Written a moment after each change
 * while there are unsaved changes; cleared once the account has everything.
 * One copy per browser: the last tab to change something writes it.
 *
 * Browser storage can be missing, full or refused (private windows), so
 * every call is guarded and failing to keep a copy never stops the work.
 */
import { parseDocument, serializeDocument, type CadDocument } from '@/features/cad/documents/document';

export const LOCAL_COPY_KEY = 'kashforge:unsaved:v1';

/** Written this long after the last change. */
export const LOCAL_COPY_MS = 1000;

export interface LocalCopyMeta {
  /** When the copy was written, ISO. */
  at: string;
  /** The account project it came from, if any, and the revision it was made from. */
  projectId: string | null;
  revision: number | null;
}

export interface LocalCopy {
  doc: CadDocument;
  meta: LocalCopyMeta;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** This browser's storage, or null where there is none or it is refused. */
export function browserStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Keep a copy. False when the browser would not store it (full, or refused). */
export function writeLocalCopy(storage: StorageLike | null, doc: CadDocument, meta: LocalCopyMeta): boolean {
  if (!storage) return false;
  try {
    storage.setItem(LOCAL_COPY_KEY, JSON.stringify({ meta, doc: JSON.parse(serializeDocument(doc)) }));
    return true;
  } catch {
    return false;
  }
}

/** The copy, checked as any project file is (and upgraded if older); null when there is none or it is not readable. */
export function readLocalCopy(storage: StorageLike | null): LocalCopy | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(LOCAL_COPY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { meta?: Partial<LocalCopyMeta>; doc?: unknown };
    const doc = parseDocument(JSON.stringify(parsed.doc ?? null));
    if (!doc.ok) return null;
    const m = parsed.meta ?? {};
    return {
      doc: doc.doc,
      meta: {
        at: typeof m.at === 'string' ? m.at : '',
        projectId: typeof m.projectId === 'string' ? m.projectId : null,
        revision: typeof m.revision === 'number' && Number.isInteger(m.revision) ? m.revision : null,
      },
    };
  } catch {
    return null;
  }
}

export function clearLocalCopy(storage: StorageLike | null): void {
  try {
    storage?.removeItem(LOCAL_COPY_KEY);
  } catch {
    // Nothing to clear, or storage refused: either way there is no copy to offer.
  }
}
