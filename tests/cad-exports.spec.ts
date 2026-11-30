/**
 * KashForge's mesh export and file names without a browser: the STL is laid
 * out byte for byte as the format says. STEP is tested on real
 * OpenCASCADE geometry in tests/cad-kernel.spec.ts. Pure: no browser.
 * Run: npx playwright test tests/cad-exports.spec.ts
 */
import { expect, test } from '@playwright/test';

import { fileStem } from '@/features/cad/exporters/download';
import { binaryStl, stlHeader } from '@/features/cad/exporters/stl';

test('binary STL: header, triangle count, normals from the winding, then each corner, mm', () => {
  // One square in the XY plane at z = 5, two triangles wound counter-clockwise seen from +Z.
  const square = { positions: [0, 0, 5, 10, 0, 5, 10, 20, 5, 0, 20, 5], indices: [0, 1, 2, 0, 2, 3] };
  const bytes = binaryStl([square, square], 'KashForge test');
  expect(bytes.byteLength).toBe(84 + 50 * 4);
  const view = new DataView(bytes);
  expect(new TextDecoder().decode(new Uint8Array(bytes, 0, 14))).toBe('KashForge test');
  expect(view.getUint32(80, true)).toBe(4);
  const floats = (at: number, n: number) => Array.from({ length: n }, (_, i) => view.getFloat32(at + 4 * i, true));
  expect(floats(84, 3)).toEqual([0, 0, 1]); // facing +Z
  expect(floats(96, 9)).toEqual([0, 0, 5, 10, 0, 5, 10, 20, 5]);
  expect(view.getUint16(84 + 48, true)).toBe(0);
});

test('an STL header never starts "solid", which would mark a text STL', () => {
  expect(new TextDecoder().decode(stlHeader('solid model')).replace(/\0+$/, '')).toBe('Solid: model');
  expect(stlHeader('é'.repeat(200)).length).toBe(80);
});

test('file names come from the project name', () => {
  expect(fileStem('Cold store: Shopian, block A')).toBe('Cold-store-Shopian-block-A');
  expect(fileStem('   ')).toBe('kashforge-project');
});
