/**
 * The Blender parts kit and the owner's door colour.
 *   public/models/coldstore_kit.glb (scripts/blender_generate_coldstore.py, run with Blender's bpy) holds every part the 3D asks
 *   for by name — the bins and crates, and the passage parts from the owner's corridor photo: the sliding door's leaf and window
 *   frame, the guard rail and its bracket, the column, the round light's housing and face — and stays small enough for a phone.
 *   The metadata lists exactly those parts, with the file's real size and hash.
 *   The colour the owner picks for the chamber doors goes from the setup form to the saved building and into the scene the 3D
 *   draws; a store saved without one has none (the 3D then paints the doors blue), and a made-up colour is dropped.
 * Pure: no browser. Run: npx playwright test tests/coldstore-kit.spec.ts
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { buildScene } from '@/components/rental/three/storeScene';
import { asBuilding, blankChamber, blankStore, DOOR_COLOUR_HEX, DOOR_COLOURS, draftFromSaved, previewChambers, storeModel } from '@/lib/coldStore';

const KIT = join(process.cwd(), 'public/models/coldstore_kit.glb');
const META = join(process.cwd(), 'public/models/coldstore_metadata.json');

/** The node names in a GLB (its JSON chunk). */
function glbNodes(buf: Buffer): string[] {
  expect(buf.toString('ascii', 0, 4), 'a binary glTF').toBe('glTF');
  const len = buf.readUInt32LE(12);
  expect(buf.toString('ascii', 16, 20)).toBe('JSON');
  const json = JSON.parse(buf.toString('utf8', 20, 20 + len)) as { nodes?: { name?: string }[] };
  return (json.nodes ?? []).map((n) => n.name ?? '');
}

const PARTS = ['Kit_Door_Leaf', 'Kit_Door_Window', 'Kit_BumpRail', 'Kit_BumpRail_Bracket', 'Kit_Column', 'Kit_Light_Housing', 'Kit_Light_Diffuser'];
const PROTOS = ['Kit_Crate_HDPE', 'Kit_Pallet_Bin', 'Kit_Apples_Cluster', 'Kit_Rack_Post', 'Kit_Rack_Beam', 'Kit_Evaporator'];

test('the kit GLB holds every part the 3D asks for, and is small', () => {
  const buf = readFileSync(KIT);
  const nodes = glbNodes(buf);
  for (const n of [...PROTOS, ...PARTS]) expect(nodes, `${n} is in the kit`).toContain(n);
  expect(buf.length, 'the whole kit under 1.5 MB').toBeLessThan(1.5 * 1024 * 1024);
  // The metadata describes this very file.
  const meta = JSON.parse(readFileSync(META, 'utf8')) as { kit: { nodes: string[]; bytes: number; sha256: string } };
  expect(meta.kit.bytes).toBe(buf.length);
  expect(meta.kit.sha256).toBe(createHash('sha256').update(buf).digest('hex'));
  expect([...meta.kit.nodes].sort()).toEqual([...PROTOS, ...PARTS].sort());
});

test('the loader asks for exactly the parts the kit has', () => {
  const loader = readFileSync(join(process.cwd(), 'src/components/rental/three/coldKit.ts'), 'utf8');
  for (const n of [...PROTOS, ...PARTS]) expect(loader, `coldKit.ts looks for ${n}`).toContain(`/^${n}$/`);
});

function store(doorColour: string) {
  const d = blankStore(null);
  Object.assign(d, { title: 'Colour test store', ownerName: 'Owner', ownerPhone: '9876543210', managerPhone: '9876543210', district: 'Shopian', area: 'Test', unit: 'm' });
  Object.assign(d.building, { length: '40', width: '30', height: '10', door: { wall: 'front', from: '18', width: '4', height: '5' }, sides: 'both', doorColour });
  const c = blankChamber(1, 'bins');
  Object.assign(c, { count: '40', kg: '250', floors: '1', length: '12', width: '9', height: '8', door: { wall: 'front', from: '1', width: '3', height: '4' }, rate: '45', unitL: '1.2', unitW: '1', unitH: '0.76', floorHeights: '8', aisle: '2.5', stackGap: '0.1', wallGap: '0.3', stackHigh: '8' });
  d.chambers = [c];
  return d;
}

test('the door colour the owner picks reaches the scene, and survives saving', () => {
  for (const colour of DOOR_COLOURS) {
    const model = storeModel(store(colour));
    expect(model.building?.doorColour, `${colour}: in the store model`).toBe(colour);
    const scene = buildScene(previewChambers(model, 'test'), model.building);
    expect(scene.building?.doorColour, `${colour}: in the scene the 3D draws`).toBe(colour);
    // Saved as JSON and read back (the database's copy), and opened again in the setup form.
    const saved = asBuilding(JSON.parse(JSON.stringify(model.building)));
    expect(saved?.doorColour).toBe(colour);
    expect(draftFromSaved({ title: 'T', owner_name: 'O', phone: '9876543210', district: 'Shopian', address: null, building: saved }, []).building.doorColour).toBe(colour);
    expect(DOOR_COLOUR_HEX[colour]).toMatch(/^#[0-9A-F]{6}$/i);
  }
});

test('no colour chosen, or a made-up one: none is saved', () => {
  expect(storeModel(store('')).building?.doorColour).toBeUndefined();
  expect(storeModel(store('purple')).building?.doorColour).toBeUndefined();
  expect(asBuilding({ ...JSON.parse(JSON.stringify(storeModel(store('')).building)), doorColour: 'purple' })?.doorColour).toBeUndefined();
});
