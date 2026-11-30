'use client';

import { Html, Line } from '@react-three/drei';
import { useEffect, useMemo } from 'react';
import { BufferAttribute, BufferGeometry } from 'three';

import { useCad } from '@/features/cad/state/CadStoreProvider';
import { currentMeasureOutcome } from '@/features/cad/state/store';
import { formatMm } from '@/features/cad/types/units';
import { VIEWPORT_COLORS } from '@/features/cad/viewport/theme';

/**
 * The Measure tool's answer in the view: a dashed line between the two
 * closest points, a dot at each end (the same size at any zoom), and the
 * distance at its middle. Drawn on top, and never picked.
 */
export function MeasureMarker() {
  const outcome = useCad((s) => currentMeasureOutcome(s));
  const ok = outcome?.ok ? outcome : null;
  const dots = useMemo(() => {
    if (!ok) return null;
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([...ok.pointA, ...ok.pointB]), 3));
    return geometry;
  }, [ok]);
  useEffect(() => () => dots?.dispose(), [dots]);
  if (!ok || !dots) return null;
  const mid: [number, number, number] = [0, 1, 2].map((i) => (ok.pointA[i] + ok.pointB[i]) / 2) as [number, number, number];
  return (
    <group renderOrder={4}>
      {ok.distanceMm > 0 && (
        <Line
          points={[[...ok.pointA], [...ok.pointB]] as [number, number, number][]}
          color={VIEWPORT_COLORS.datumSelected}
          lineWidth={2}
          dashed
          dashSize={Math.max(ok.distanceMm / 24, 1)}
          gapSize={Math.max(ok.distanceMm / 48, 0.5)}
          depthTest={false}
          raycast={() => null}
        />
      )}
      <points geometry={dots} dispose={null} raycast={() => null}>
        <pointsMaterial color={VIEWPORT_COLORS.datumSelected} size={7} sizeAttenuation={false} depthTest={false} />
      </points>
      <Html position={mid} center zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
        <div className="whitespace-nowrap rounded bg-white/95 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-ink shadow ring-1 ring-forest-line">
          {ok.contact === 'apart' ? formatMm(ok.distanceMm, 1) : ok.contact === 'touching' ? 'touching' : 'overlap'}
        </div>
      </Html>
    </group>
  );
}
