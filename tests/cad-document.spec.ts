/**
 * KashForge's project file and dependency graph: what a saved model looks
 * like, what loading refuses, how old files are upgraded, and the rules that
 * keep operations unambiguous. Pure: no browser.
 * Run: npx playwright test tests/cad-document.spec.ts
 */
import { expect, test } from '@playwright/test';

import { SCHEMA_VERSION, createDocument, parseDocument, serializeDocument, type CadDocument } from '@/features/cad/documents/document';
import type { Feature } from '@/features/cad/documents/features';
import { bodyIds, consumersOf, downstreamOf, featureInputs, validateGraph } from '@/features/cad/documents/graph';

const box = (id: string, name = id): Feature => ({ id, name, visible: true, type: 'box', params: { length: 1000, width: 1000, height: 1000, x: 0, y: 0, z: 0 } });
const cut = (id: string, target: string, tools: string[], name = id): Feature => ({ id, name, visible: true, type: 'boolean', params: { op: 'cut', target, tools } });
const shell = (id: string, target: string, name = id): Feature => ({ id, name, visible: true, type: 'shell', params: { target, thickness: 100, open: 'none' } });

function chamberModel(): Feature[] {
  return [box('room', 'Chamber'), shell('walls', 'room', 'Shell 1'), box('door', 'Door'), cut('opening', 'walls', ['door'], 'Cut 1')];
}

test.describe('dependency graph', () => {
  test('inputs, consumers, bodies and what is built from what', () => {
    const features = chamberModel();
    expect(featureInputs(features[3])).toEqual(['walls', 'door']);
    expect(Object.fromEntries(consumersOf(features))).toEqual({ room: 'walls', walls: 'opening', door: 'opening' });
    expect(bodyIds(features)).toEqual(['opening']);
    expect([...downstreamOf(features, 'room')].sort()).toEqual(['opening', 'walls']);
    expect([...downstreamOf(features, 'door')]).toEqual(['opening']);
    expect(validateGraph(features)).toEqual({ ok: true });
  });

  test('refuses inputs that come later, are missing, are used twice, or repeat', () => {
    expect(validateGraph([shell('s', 'b', 'Shell 1'), box('b', 'Box 1')])).toEqual({ ok: false, error: 'Shell 1 needs Box 1, which comes after it.' });
    expect(validateGraph([shell('s', 'nope', 'Shell 1')])).toEqual({ ok: false, error: 'Shell 1 needs a solid that is not in the model.' });
    expect(validateGraph([box('a', 'Box 1'), shell('s1', 'a', 'Shell 1'), shell('s2', 'a', 'Shell 2')])).toEqual({ ok: false, error: 'Box 1 is already part of Shell 1.' });
    expect(validateGraph([box('a', 'Box 1'), cut('c', 'a', ['a'], 'Cut 1')])).toEqual({ ok: false, error: 'Cut 1 uses the same solid twice.' });
    expect(validateGraph([box('a'), box('a')]).ok).toBe(false);
  });
});

test.describe('project file', () => {
  const doc = (): CadDocument => createDocument('Shopian CA store', chamberModel(), new Date('2026-11-29T10:00:00.000Z'));

  test('a saved project reads back exactly as it was', () => {
    const original = doc();
    const text = serializeDocument(original);
    expect(JSON.parse(text)).toMatchObject({ format: 'kashforge', schemaVersion: SCHEMA_VERSION, units: 'mm', upAxis: 'Z' });
    expect(parseDocument(text)).toEqual({ ok: true, doc: original });
  });

  test('stores features and parameters, never meshes', () => {
    const text = serializeDocument(doc());
    expect(text).not.toMatch(/positions|indices|normals|mesh/i);
    expect(text.length).toBeLessThan(5000);
  });

  test('refuses files that are not KashForge projects, with a reason', () => {
    expect(parseDocument('{nope')).toEqual({ ok: false, error: 'This is not a KashForge project file: it is not valid JSON.' });
    expect(parseDocument('[]')).toEqual({ ok: false, error: 'This is not a KashForge project file.' });
    expect(parseDocument(JSON.stringify({ format: 'step' }))).toEqual({ ok: false, error: 'This is not a KashForge project file.' });
    expect(parseDocument(JSON.stringify({ format: 'kashforge', schemaVersion: 'one' }))).toEqual({ ok: false, error: 'This project file has no valid schema version.' });
  });

  test('refuses a project from a newer KashForge instead of half-reading it', () => {
    const text = JSON.stringify({ ...doc(), schemaVersion: SCHEMA_VERSION + 1 });
    const result = parseDocument(text);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/newer version of KashForge \(file schema 2, this app reads up to 1\)/);
  });

  test('refuses damaged files and inconsistent models', () => {
    const damaged = { ...doc(), features: [{ ...box('a'), params: { length: -5, width: 1, height: 1, x: 0, y: 0, z: 0 } }] };
    const r1 = parseDocument(JSON.stringify(damaged));
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.error).toMatch(/^This project file is damaged or incomplete \(at features\.0\.params\.length\)/);

    const inconsistent = { ...doc(), features: [shell('s', 'b', 'Shell 1'), box('b', 'Box 1')] };
    expect(parseDocument(JSON.stringify(inconsistent))).toEqual({
      ok: false,
      error: "This project file's model is inconsistent: Shell 1 needs Box 1, which comes after it.",
    });
  });

  test('upgrades an older file step by step through the migrations', () => {
    // A pretend schema 0 file stored "items" instead of "features" and had no up axis.
    const old = { format: 'kashforge', schemaVersion: 0, name: 'Old store', units: 'mm', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', items: [box('a', 'Box 1')] };
    const migrations = {
      0: (raw: Record<string, unknown>) => {
        const { items, ...rest } = raw;
        return { ...rest, upAxis: 'Z', features: items };
      },
    };
    const result = parseDocument(JSON.stringify(old), migrations);
    expect(result).toMatchObject({ ok: true, migratedFrom: 0, doc: { schemaVersion: 1, upAxis: 'Z', features: [{ name: 'Box 1' }] } });
    expect(parseDocument(JSON.stringify(old)).ok).toBe(false);
  });
});
