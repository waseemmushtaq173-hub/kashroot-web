'use client';

import { useEffect, useMemo } from 'react';
import { BoxGeometry, BufferAttribute, BufferGeometry, InstancedMesh, Matrix4 } from 'three';

import type { ChamberParams } from '@/features/cad/documents/chamber';
import { chamberLayout, type ChamberLayout } from '@/features/cad/modules/coldstore/layout';
import { VIEWPORT_COLORS } from '@/features/cad/viewport/theme';

/** Never picked: a click goes to the chamber itself. */
const noRaycast = () => null;

/** The block a stack's bins or cartons fill on its place: lowest corner and size, mm. */
function blockOf(layout: ChamberLayout, [x, y, z]: [number, number, number]) {
  const [bx, by, bz] = layout.bin;
  return {
    x: x + layout.gridOffset[0],
    y: y + layout.gridOffset[1],
    z: z + layout.base,
    w: layout.grid[0] * bx,
    d: layout.grid[1] * by,
    h: layout.layers * bz,
  };
}

/** The outline of each stack, with a line round it at every layer, as one set of line segments. */
function stackEdges(layout: ChamberLayout): BufferGeometry {
  const bz = layout.bin[2];
  const levels = layout.drawStacks ? [0, layout.layers] : Array.from({ length: layout.layers + 1 }, (_, k) => k);
  const perStack = 4 * 2 * 3 + levels.length * 4 * 2 * 3;
  const out = new Float32Array(layout.stacks.length * perStack);
  let i = 0;
  const seg = (a: number[], b: number[]) => {
    out.set(a, i);
    out.set(b, i + 3);
    i += 6;
  };
  for (const stack of layout.stacks) {
    const { x, y, z, w, d, h } = blockOf(layout, stack);
    const corners = [
      [x, y],
      [x + w, y],
      [x + w, y + d],
      [x, y + d],
    ];
    for (const [cx, cy] of corners) seg([cx, cy, z], [cx, cy, z + h]);
    for (const k of levels) {
      const lz = z + k * bz;
      for (let c = 0; c < 4; c++) {
        const [ax, ay] = corners[c];
        const [nx, ny] = corners[(c + 1) % 4];
        seg([ax, ay, lz], [nx, ny, lz]);
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(out, 3));
  return geometry;
}

type Copies = { size: [number, number, number]; at: [number, number, number][]; scale?: [number, number, number][] } | null;

/** Copies of one box as one instanced mesh, placed by their lowest corners and, when given, scaled per copy. */
function useInstances(spec: Copies): InstancedMesh | null {
  const mesh = useMemo(() => {
    if (!spec || spec.at.length === 0) return null;
    const [sx, sy, sz] = spec.size;
    const geometry = new BoxGeometry(sx, sy, sz);
    geometry.translate(sx / 2, sy / 2, sz / 2);
    const instanced = new InstancedMesh(geometry, undefined, spec.at.length);
    const m = new Matrix4();
    const s = new Matrix4();
    spec.at.forEach(([x, y, z], n) => {
      m.makeTranslation(x, y, z);
      if (spec.scale) m.multiply(s.makeScale(...spec.scale[n]));
      instanced.setMatrixAt(n, m);
    });
    instanced.instanceMatrix.needsUpdate = true;
    instanced.computeBoundingSphere();
    return instanced;
  }, [spec]);
  useEffect(
    () => () => {
      mesh?.geometry.dispose();
      mesh?.dispose();
    },
    [mesh],
  );
  return mesh;
}

/** Every bin or carton (or, past MAX_DRAWN_BINS, each stack as one block). */
function unitCopies(layout: ChamberLayout): Copies {
  const [bx, by, bz] = layout.bin;
  if (layout.drawStacks) {
    const blocks = layout.stacks.map((s) => blockOf(layout, s));
    return { size: [1, 1, 1], at: blocks.map((b) => [b.x, b.y, b.z]), scale: blocks.map((b) => [b.w - 2, b.d - 2, b.h - 2]) };
  }
  const at: [number, number, number][] = [];
  const perLayer = layout.grid[0] * layout.grid[1];
  for (const stack of layout.stacks) {
    const b = blockOf(layout, stack);
    for (let k = 0; k < layout.layers; k++) {
      // The top layer holds what is left when a count is set.
      const here = Math.min(perLayer, layout.binsPerStack - k * perLayer);
      for (let n = 0; n < here; n++) at.push([b.x + (n % layout.grid[0]) * bx, b.y + Math.floor(n / layout.grid[0]) * by, b.z + k * bz]);
    }
  }
  // A little smaller than the bin or carton, so neighbours and the edges between them stay readable.
  return { size: [bx - 2, by - 2, bz - 2], at };
}

/** The bases under racked places (pallets or decks). */
function baseCopies(layout: ChamberLayout): Copies {
  if (!layout.racked || layout.base <= 0) return null;
  return { size: [layout.place[0] - 10, layout.place[1] - 10, layout.base], at: layout.stacks.map(([x, y, z]) => [x + 5, y + 5, z]) };
}

const POST = 70;
const RAIL = 55;

/**
 * Steel racking for cartons, drawn as the booking site's 3D twin draws it:
 * a post at each corner of a place, and a rail along its front and back
 * edges at every layer.
 */
function postCopies(layout: ChamberLayout): Copies {
  if (!layout.racked || layout.stacks.length === 0) return null;
  const [pw, pd] = layout.place;
  const high = layout.stackTop - layout.stacks[0][2];
  const at: [number, number, number][] = [];
  for (const [x, y, z] of layout.stacks) for (const [dx, dy] of [[0, 0], [pw - POST, 0], [0, pd - POST], [pw - POST, pd - POST]]) at.push([x + dx, y + dy, z]);
  return { size: [POST, POST, Math.max(high, 1)], at };
}

function railCopies(layout: ChamberLayout): Copies {
  if (!layout.racked) return null;
  const [pw, pd] = layout.place;
  const at: [number, number, number][] = [];
  for (const [x, y, z] of layout.stacks) {
    for (let k = 0; k <= layout.layers; k++) {
      const rz = z + layout.base + k * layout.bin[2] - RAIL;
      if (rz < z) continue;
      at.push([x, y, rz], [x, y + pd - RAIL, rz]);
    }
  }
  return { size: [pw, RAIL, RAIL], at };
}

/**
 * What stands inside a chamber: its bins or crates stacked on the floor, or
 * its cartons on racked places, as laid out by lib/coldLayout; the walkway
 * painted on the floor; and the cooling units on the back wall. Drawn from
 * the chamber's parameters in the page; the panels are the solid
 * OpenCASCADE builds.
 */
export function ChamberContents({ params, stacksOnly = false }: { params: ChamberParams; stacksOnly?: boolean }) {
  // A cold store draws whole stacks when all its chambers together pass the limit, not just one of them.
  const layout = useMemo(() => {
    const l = chamberLayout(params);
    return stacksOnly && !l.drawStacks ? { ...l, drawStacks: true } : l;
  }, [params, stacksOnly]);
  const units = useInstances(useMemo(() => unitCopies(layout), [layout]));
  const bases = useInstances(useMemo(() => baseCopies(layout), [layout]));
  const posts = useInstances(useMemo(() => postCopies(layout), [layout]));
  const rails = useInstances(useMemo(() => railCopies(layout), [layout]));
  const edges = useMemo(() => stackEdges(layout), [layout]);
  useEffect(() => () => edges.dispose(), [edges]);

  return (
    <group raycast={noRaycast}>
      {units && (
        <primitive object={units} raycast={noRaycast}>
          <meshStandardMaterial attach="material" color={layout.racked ? VIEWPORT_COLORS.carton : VIEWPORT_COLORS.bin} roughness={0.9} metalness={0} />
        </primitive>
      )}
      {bases && (
        <primitive object={bases} raycast={noRaycast}>
          <meshStandardMaterial attach="material" color={VIEWPORT_COLORS.bin} roughness={0.9} metalness={0} />
        </primitive>
      )}
      {posts && (
        <primitive object={posts} raycast={noRaycast}>
          <meshStandardMaterial attach="material" color={VIEWPORT_COLORS.rack} roughness={0.5} metalness={0.3} />
        </primitive>
      )}
      {rails && (
        <primitive object={rails} raycast={noRaycast}>
          <meshStandardMaterial attach="material" color={VIEWPORT_COLORS.rack} roughness={0.5} metalness={0.3} />
        </primitive>
      )}
      <lineSegments geometry={edges} raycast={noRaycast} dispose={null}>
        <lineBasicMaterial color={VIEWPORT_COLORS.binEdge} />
      </lineSegments>
      {layout.aisle && (
        <mesh
          position={[(layout.aisle.min[0] + layout.aisle.max[0]) / 2, (layout.aisle.min[1] + layout.aisle.max[1]) / 2, layout.aisle.min[2] + 1]}
          raycast={noRaycast}
        >
          <planeGeometry args={[layout.aisle.max[0] - layout.aisle.min[0], layout.aisle.max[1] - layout.aisle.min[1]]} />
          <meshBasicMaterial color={VIEWPORT_COLORS.aisle} polygonOffset polygonOffsetFactor={-1} />
        </mesh>
      )}
      {layout.coolers.map((c, i) => (
        <mesh key={i} position={[(c.min[0] + c.max[0]) / 2, (c.min[1] + c.max[1]) / 2, (c.min[2] + c.max[2]) / 2]} raycast={noRaycast}>
          <boxGeometry args={[c.max[0] - c.min[0], c.max[1] - c.min[1], c.max[2] - c.min[2]]} />
          <meshStandardMaterial color={VIEWPORT_COLORS.cooler} roughness={0.6} metalness={0.1} />
        </mesh>
      ))}
    </group>
  );
}
