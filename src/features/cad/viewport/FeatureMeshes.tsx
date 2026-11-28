'use client';

import type { ThreeEvent } from '@react-three/fiber';
import { useSyncExternalStore } from 'react';

import type { Feature } from '@/features/cad/documents/features';
import { useKernel } from '@/features/cad/engine/KernelProvider';
import type { MeshEntry } from '@/features/cad/engine/meshCache';
import { useCad, useCadStoreApi } from '@/features/cad/state/CadStoreProvider';
import { CLICK_TOLERANCE_PX, VIEWPORT_COLORS } from '@/features/cad/viewport/theme';

function Solid({ feature, entry }: { feature: Feature; entry: MeshEntry }) {
  const api = useCadStoreApi();
  const selected = useCad((s) => s.selection?.kind === 'feature' && s.selection.id === feature.id);
  const hovered = useCad((s) => s.hover?.kind === 'feature' && s.hover.id === feature.id);
  const color = selected ? VIEWPORT_COLORS.solidSelected : hovered ? VIEWPORT_COLORS.solidHover : VIEWPORT_COLORS.solid;

  const onOver = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    api.getState().setHover({ kind: 'feature', id: feature.id });
  };
  const onOut = () => {
    const { hover, setHover } = api.getState();
    if (hover?.kind === 'feature' && hover.id === feature.id) setHover(null);
  };
  const onClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (e.delta > CLICK_TOLERANCE_PX) return;
    api.getState().select({ kind: 'feature', id: feature.id });
  };

  // dispose={null}: the mesh cache owns these geometries and frees them itself.
  return (
    <group name={feature.id}>
      <mesh geometry={entry.geometry} dispose={null} onPointerOver={onOver} onPointerOut={onOut} onClick={onClick}>
        {/* Pushed back slightly so edges and datum planes draw cleanly on its faces. */}
        <meshStandardMaterial color={color} roughness={0.85} metalness={0} polygonOffset polygonOffsetFactor={1} polygonOffsetUnits={1} />
      </mesh>
      <lineSegments geometry={entry.edges} dispose={null}>
        <lineBasicMaterial color={selected ? VIEWPORT_COLORS.edgeSelected : VIEWPORT_COLORS.edge} />
      </lineSegments>
    </group>
  );
}

/** The model's solids, drawn from the latest meshes the worker sent. */
export function FeatureMeshes() {
  const { meshes } = useKernel();
  useSyncExternalStore(meshes.subscribe, meshes.getVersion, meshes.getVersion);
  const features = useCad((s) => s.features);
  return (
    <group>
      {features.map((feature) => {
        const entry = meshes.get(feature.id);
        return feature.visible && entry ? <Solid key={feature.id} feature={feature} entry={entry} /> : null;
      })}
    </group>
  );
}
