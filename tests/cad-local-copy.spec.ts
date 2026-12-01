/**
 * The copy of the model kept on this device: written, read back (checked
 * like any project file), cleared, and never a throw when storage is
 * missing, full or refused. Pure: no browser.
 * Run: npx playwright test tests/cad-local-copy.spec.ts
 */
import { expect, test } from '@playwright/test';

import { createDocument } from '@/features/cad/documents/document';
import { clearLocalCopy, LOCAL_COPY_KEY, readLocalCopy, writeLocalCopy, type StorageLike } from '@/features/cad/persistence/localCopy';
import { createCadStore } from '@/features/cad/state/store';

function memory(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
}

const refusing: StorageLike = {
  getItem: () => {
    throw new Error('SecurityError');
  },
  setItem: () => {
    throw new Error('QuotaExceededError');
  },
  removeItem: () => {
    throw new Error('SecurityError');
  },
};

test('a copy is written and read back as the same model, with where it came from', () => {
  const store = createCadStore();
  store.getState().startDraft('box');
  store.getState().commitDraft();
  const doc = store.getState().toDocument(new Date('2026-12-01T10:00:00Z'));
  const storage = memory();
  expect(writeLocalCopy(storage, doc, { at: '2026-12-01T10:00:01Z', projectId: 'p1', revision: 3 })).toBe(true);
  const copy = readLocalCopy(storage);
  expect(copy?.doc).toEqual(doc);
  expect(copy?.meta).toEqual({ at: '2026-12-01T10:00:01Z', projectId: 'p1', revision: 3 });
  clearLocalCopy(storage);
  expect(readLocalCopy(storage)).toBeNull();
});

test('a damaged or foreign copy is not offered', () => {
  const storage = memory();
  for (const raw of ['not json', '{}', JSON.stringify({ doc: { format: 'other' } }), JSON.stringify({ meta: {}, doc: { ...createDocument('X'), features: 'oops' } })]) {
    storage.data.set(LOCAL_COPY_KEY, raw);
    expect(readLocalCopy(storage), raw).toBeNull();
  }
  // Odd metadata is dropped, the model kept.
  storage.data.set(LOCAL_COPY_KEY, JSON.stringify({ meta: { at: 5, projectId: ['x'], revision: 1.5 }, doc: createDocument('Kept') }));
  expect(readLocalCopy(storage)?.meta).toEqual({ at: '', projectId: null, revision: null });
});

test('no storage, a full one or a refused one: nothing kept, nothing thrown', () => {
  const doc = createDocument('X');
  expect(writeLocalCopy(null, doc, { at: '', projectId: null, revision: null })).toBe(false);
  expect(writeLocalCopy(refusing, doc, { at: '', projectId: null, revision: null })).toBe(false);
  expect(readLocalCopy(refusing)).toBeNull();
  expect(() => clearLocalCopy(refusing)).not.toThrow();
});
