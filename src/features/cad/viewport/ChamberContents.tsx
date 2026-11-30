'use client';

import { useEffect, useMemo } from 'react';
import { BoxGeometry, BufferAttribute, BufferGeometry, InstancedMesh, Matrix4 } from 'three';

import type { ChamberParams } from '@/features/cad/documents/chamber';
import { chamberLayout, type ChamberLayout } from '@/features/cad/modules/coldstore/layout';
import { VIEWPORT_COLORS } from '@/features/cad/viewport/theme';

/** Never picked: a click goes to the chamber itself. */
const noRaycast = () => null;

/** The outline of each stack, with a line round it at every bin, as one set of line segments. */
function stackEdges(layout: ChamberLayout): BufferGeometry {
  const [bx, by, bz] = layout.bin;
  const levels = layout.drawStacks ? [0, layout.binsPerStack] : Array.from({ length: layout.binsPerStack + 1 }, (_, k) => k);
  const top = layout.binsPerStack * bz;
  const perStack = 4 * 2 * 3 + levels.length * 4 * 2 * 3;
  const out = new Float32Array(layout.stacks.length * perStack);
  let i = 0;
  const seg = (a: number[], b: number[]) => {
    out.set(a, i);
    out.set(b, i + 3);
    i += 6;
  };
  for (const [x, y, z] of layout.stacks) {
    const corners = [
      [x, y],
      [x + bx, y],
      [x + bx, y + by],
      [x, y + by],
    ];
    for (const [cx, cy] of corners) seg([cx, cy, z], [cx, cy, z + top]);
    for (const k of levels) {
      const h = z + k * bz;
      for (let c = 0; c < 4; c++) {
        const [ax, ay] = corners[c];
        const [nx, ny] = corners[(c + 1) % 4];
        seg([ax, ay, h], [nx, ny, h]);
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(out, 3));
  return geometry;
}

/** Bins (or whole stacks, past MAX_DRAWN_BINS) as copies of one box. */
function useBinMesh(layout: ChamberLayout): InstancedMesh | null {
  const mesh = useMemo(() => {
    const [bx, by, bz] = layout.bin;
    const high = layout.drawStacks ? layout.binsPerStack : 1;
    const each = layout.drawStacks ? 1 : layout.binsPerStack;
    const count = layout.stacks.length * each;
    if (count === 0) return null;
    // A little smaller than the bin, so neighbours and the edges between them stay readable.
    const geometry = new BoxGeometry(bx - 2, by - 2, bz * high - 2);
    geometry.translate(bx / 2, by / 2, (bz * high) / 2);
    const instanced = new InstancedMesh(geometry, undefined, count);
    const m = new Matrix4();
    let n = 0;
    for (const [x, y, z] of layout.stacks) {
      for (let k = 0; k < each; k++) instanced.setMatrixAt(n++, m.makeTranslation(x, y, z + k * bz));
    }
    instanced.instanceMatrix.needsUpdate = true;
    instanced.computeBoundingSphere();
    return instanced;
  }, [layout]);
  useEffect(
    () => () => {
      mesh?.geometry.dispose();
      mesh?.dispose();
    },
    [mesh],
  );
  return mesh;
}

/**
 * What stands inside a chamber: its stacks of bins as laid out by
 * lib/coldLayout, the walkway painted on the floor, and the cooling units
 * on the back wall. Drawn from the chamber's parameters in the page; the
 * chamber's panels are the solid OpenCASCADE builds.
 */
export function ChamberContents({ params }: { params: ChamberParams }) {
  const layout = useMemo(() => chamberLayout(params), [params]);
  const bins = useBinMesh(layout);
  const edges = useMemo(() => stackEdges(layout), [layout]);
  useEffect(() => () => edges.dispose(), [edges]);

  return (
    <group raycast={noRaycast}>
      {bins && (
        <primitive object={bins} raycast={noRaycast}>
          <meshStandardMaterial attach="material" color={VIEWPORT_COLORS.bin} roughness={0.9} metalness={0} />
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
