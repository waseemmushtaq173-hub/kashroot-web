/**
 * KashForge sketch geometry without the kernel: plane conventions, profile
 * checks, revolve axis checks and switching outline kinds. Pure: no browser.
 * Run: npx playwright test tests/cad-sketch.spec.ts
 */
import { expect, test } from '@playwright/test';

import { validateParams, type Feature, type SketchParams } from '@/features/cad/documents/features';
import { validateGraph } from '@/features/cad/documents/graph';
import { axisLabel, convertProfile, directionLabel, planeOrigin, profileExtents, revolveProblem, sketchProblem } from '@/features/cad/documents/sketch';

const rect = (over: Partial<Extract<SketchParams, { profile: 'rectangle' }>> = {}): SketchParams => ({
  plane: 'XY', offset: 0, profile: 'rectangle', u: 0, v: 0, width: 2000, height: 1000, cornerRadius: 0, ...over,
});
const poly = (points: number[], plane: SketchParams['plane'] = 'XY'): SketchParams => ({ plane, offset: 0, profile: 'polygon', points });

test('planes name their offset and directions in world axes', () => {
  expect(planeOrigin('XY', 500)).toEqual([0, 0, 500]);
  expect(planeOrigin('XZ', 500)).toEqual([0, 500, 0]);
  expect(planeOrigin('YZ', 500)).toEqual([500, 0, 0]);
  expect(directionLabel('XY', 'normal')).toBe('Along +Z');
  expect(directionLabel('XZ', 'normal')).toBe('Along −Y');
  expect(directionLabel('XZ', 'reverse')).toBe('Along +Y');
  expect(directionLabel('YZ', 'both')).toBe('Both ways, centred on the sketch');
  expect(axisLabel('XZ', 'v')).toBe('About the Z axis (V)');
  expect(axisLabel('YZ', 'u')).toBe('About the Y axis (U)');
});

test('profile extents', () => {
  expect(profileExtents(rect({ u: 100, v: -50 }))).toEqual({ uMin: 100, uMax: 2100, vMin: -50, vMax: 950 });
  expect(profileExtents({ plane: 'XY', offset: 0, profile: 'circle', u: 10, v: 20, radius: 5 })).toEqual({ uMin: 5, uMax: 15, vMin: 15, vMax: 25 });
  expect(profileExtents(poly([0, 0, 300, 0, 300, 100, 100, 100, 100, 200, 0, 200]))).toEqual({ uMin: 0, uMax: 300, vMin: 0, vMax: 200 });
});

test('a rounded corner must fit the rectangle', () => {
  expect(sketchProblem(rect({ cornerRadius: 499 }))).toBeNull();
  expect(sketchProblem(rect({ cornerRadius: 500 }))).toBe('The corner radius must be less than half the shorter side (under 500 mm).');
  expect(validateParams('sketch', rect({ cornerRadius: 600 }))).toEqual({ ok: false, error: 'The corner radius must be less than half the shorter side (under 500 mm).' });
});

test('polygons must go round once, without crossing, repeats or zero area', () => {
  const L = [0, 0, 300, 0, 300, 100, 100, 100, 100, 200, 0, 200];
  expect(sketchProblem(poly(L))).toBeNull();
  // A bow tie: edges 1 and 3 cross.
  expect(sketchProblem(poly([0, 0, 100, 100, 100, 0, 0, 100]))).toMatch(/edges cross \(edge 1 meets edge 3\)/);
  expect(sketchProblem(poly([0, 0, 100, 0, 100, 0, 0, 100]))).toBe('Corners 2 and 3 are at the same place.');
  expect(sketchProblem(poly([0, 0, 100, 0, 200, 0]))).toBe('The polygon has no area: its corners lie on one line.');
  expect(validateParams('sketch', poly([0, 0, 100, 0]))).toEqual({ ok: false, error: 'A polygon needs 3 to 64 corners, each within 10,00,000 mm of the origin.' });
});

test('revolve needs the outline on one side of the axis', () => {
  const ring = rect({ plane: 'XZ', u: 100, v: 0, width: 100, height: 300 });
  expect(revolveProblem(ring, 'v')).toBeNull();
  expect(revolveProblem(rect({ plane: 'XZ', u: 0, width: 100 }), 'v')).toBeNull(); // touching the axis is fine
  expect(revolveProblem(rect({ plane: 'XZ', u: -50, width: 100 }), 'v')).toMatch(/crosses the axis line \(U = 0\)/);
  expect(revolveProblem(rect({ v: -10 }), 'u')).toMatch(/crosses the axis line \(V = 0\)/);
});

test('switching outline kind keeps the plane, size and place', () => {
  const r = rect({ plane: 'YZ', offset: 250, u: 100, v: 200, width: 400, height: 200 });
  const asCircle = convertProfile(r, 'circle');
  expect(asCircle).toEqual({ plane: 'YZ', offset: 250, profile: 'circle', u: 300, v: 300, radius: 100 });
  const asPolygon = convertProfile(r, 'polygon');
  expect(asPolygon).toEqual({ plane: 'YZ', offset: 250, profile: 'polygon', points: [100, 200, 500, 200, 500, 400, 100, 400] });
  expect(convertProfile(asPolygon, 'rectangle')).toEqual({ ...r, cornerRadius: 0 });
  expect(sketchProblem(asPolygon)).toBeNull();
});

test('extrude and revolve take sketches; other operations take solids', () => {
  const sketch: Feature = { id: 's', name: 'Sketch 1', visible: true, type: 'sketch', params: rect() };
  const box: Feature = { id: 'b', name: 'Box 1', visible: true, type: 'box', params: { length: 1, width: 1, height: 1, x: 0, y: 0, z: 0 } };
  const extrudeBox: Feature = { id: 'e', name: 'Extrude 1', visible: true, type: 'extrude', params: { target: 'b', distance: 100, direction: 'normal' } };
  const shellSketch: Feature = { id: 'h', name: 'Shell 1', visible: true, type: 'shell', params: { target: 's', thickness: 10, open: 'none' } };
  expect(validateGraph([box, extrudeBox])).toEqual({ ok: false, error: 'Extrude 1 needs a sketch, and Box 1 is a solid.' });
  expect(validateGraph([sketch, shellSketch])).toEqual({ ok: false, error: 'Shell 1 needs solids, and Sketch 1 is a sketch. Extrude or revolve it first.' });
  expect(validateGraph([sketch, { ...extrudeBox, params: { ...extrudeBox.params, target: 's' } } as Feature]).ok).toBe(true);
});
