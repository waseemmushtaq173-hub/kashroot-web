'use client';

import { useMemo } from 'react';

import { arrangeChambers, storeChamber, type StoreParams } from '@/features/cad/documents/store';
import { chamberLayout, MAX_DRAWN_BINS } from '@/features/cad/modules/coldstore/layout';
import { ChamberContents } from '@/features/cad/viewport/ChamberContents';
import { VIEWPORT_COLORS } from '@/features/cad/viewport/theme';

const noRaycast = () => null;

/**
 * What stands inside a cold store: the passage from the main door painted
 * on the floor, and in every chamber its stacks, walkway and cooling units,
 * turned and placed with the chamber exactly as the worker placed its panels.
 */
export function StoreContents({ params }: { params: StoreParams }) {
  const arrangement = useMemo(() => arrangeChambers(params), [params]);
  const chamber = useMemo(() => storeChamber(params), [params]);
  // Every chamber is alike: past the limit for the whole store, each is drawn as whole stacks.
  const stacksOnly = useMemo(() => params.count * chamberLayout(chamber).bins > MAX_DRAWN_BINS, [chamber, params.count]);
  const { passage } = arrangement;
  return (
    <group raycast={noRaycast}>
      <mesh position={[(passage.min[0] + passage.max[0]) / 2, (passage.min[1] + passage.max[1]) / 2, params.z + 1]} raycast={noRaycast}>
        <planeGeometry args={[passage.max[0] - passage.min[0], passage.max[1] - passage.min[1]]} />
        <meshBasicMaterial color={VIEWPORT_COLORS.aisle} transparent opacity={0.55} polygonOffset polygonOffsetFactor={-1} />
      </mesh>
      {arrangement.placements.map((pl) => (
        <group key={pl.index} position={pl.offset} rotation={[0, 0, (pl.turn * Math.PI) / 180]}>
          <ChamberContents params={chamber} stacksOnly={stacksOnly} />
        </group>
      ))}
    </group>
  );
}
