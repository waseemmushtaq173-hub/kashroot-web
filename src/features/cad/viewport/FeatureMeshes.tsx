'use client';

import type { ThreeEvent } from '@react-three/fiber';
import { useSyncExternalStore } from 'react';
import { DoubleSide } from 'three';

import type { Feature } from '@/features/cad/documents/features';
import { bodyIds } from '@/features/cad/documents/graph';
import { useKernel } from '@/features/cad/engine/KernelProvider';
import type { MeshEntry } from '@/features/cad/engine/meshCache';
import { useCad, useCadStoreApi } from '@/features/cad/state/CadStoreProvider';
import { ChamberContents } from '@/features/cad/viewport/ChamberContents';
import { StoreContents } from '@/features/cad/viewport/StoreContents';
import { NOT_EXPORTED } from '@/features/cad/exporters/glb';
import { CLICK_TOLERANCE_PX, VIEWPORT_COLORS } from '@/features/cad/viewport/theme';

function Solid({ feature, entry }: { feature: Feature; entry: MeshEntry }) {
  const isSketch = feature.type === 'sketch';
  const isChamber = feature.type === 'chamber' || feature.type === 'store';
  const api = useCadStoreApi();
  const seeThrough = useCad((s) => s.seeThrough) && isChamber;
  const selected = useCad((s) => s.selection?.kind === 'feature' && s.selection.id === feature.id);
  const hovered = useCad((s) => s.hover?.kind === 'feature' && s.hover.id === feature.id);
  const color = selected ? VIEWPORT_COLORS.solidSelected : hovered ? VIEWPORT_COLORS.solidHover : isChamber ? VIEWPORT_COLORS.panel : VIEWPORT_COLORS.solid;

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
        {isSketch ? (
          // A sketch is a flat outline, not a solid: see-through, both sides, unlit.
          <meshBasicMaterial color={selected ? VIEWPORT_COLORS.datumSelected : hovered ? VIEWPORT_COLORS.datumHover : VIEWPORT_COLORS.sketch} transparent opacity={selected ? 0.32 : 0.22} side={DoubleSide} depthWrite={false} />
        ) : seeThrough ? (
          // A chamber's panels, see-through so the stacks inside show; both sides, so the inner faces show too.
          // Keyed: switching between see-through and solid makes a fresh material, as three.js needs.
          <meshStandardMaterial key="see-through" color={color} roughness={0.85} metalness={0} transparent opacity={selected || hovered ? 0.3 : 0.16} side={DoubleSide} depthWrite={false} />
        ) : (
          // Pushed back slightly so edges and datum planes draw cleanly on its faces.
          <meshStandardMaterial key="solid" color={color} roughness={0.85} metalness={0} polygonOffset polygonOffsetFactor={1} polygonOffsetUnits={1} />
        )}
      </mesh>
      <lineSegments geometry={entry.edges} dispose={null}>
        <lineBasicMaterial color={selected ? VIEWPORT_COLORS.edgeSelected : isSketch ? VIEWPORT_COLORS.sketchEdge : VIEWPORT_COLORS.edge} />
      </lineSegments>
      {feature.type === 'chamber' && <ChamberContents params={feature.params} />}
      {feature.type === 'store' && <StoreContents params={feature.params} />}
    </group>
  );
}

/**
 * A selected input of an operation (a door cutter inside a Cut, say) drawn
 * see-through, with its edges on top, so you can see what you are editing.
 * It is not a solid of the model, so it cannot be picked.
 */
function Ghost({ entry }: { entry: MeshEntry }) {
  return (
    <group name={NOT_EXPORTED}>
      <mesh geometry={entry.geometry} dispose={null} renderOrder={2} raycast={() => null}>
        <meshBasicMaterial color={VIEWPORT_COLORS.datumHover} transparent opacity={0.22} depthWrite={false} />
      </mesh>
      <lineSegments geometry={entry.edges} dispose={null} renderOrder={3} raycast={() => null}>
        <lineBasicMaterial color={VIEWPORT_COLORS.datumSelected} depthTest={false} transparent opacity={0.9} />
      </lineSegments>
    </group>
  );
}

/** The model's bodies, drawn from the latest meshes the worker sent; inputs of operations are drawn only as a ghost when selected. */
export function FeatureMeshes() {
  const { meshes, modelRef } = useKernel();
  useSyncExternalStore(meshes.subscribe, meshes.getVersion, meshes.getVersion);
  const features = useCad((s) => s.features);
  const selectedId = useCad((s) => (s.selection?.kind === 'feature' ? s.selection.id : null));
  const bodies = new Set(bodyIds(features));
  const ghost = selectedId && !bodies.has(selectedId) ? meshes.get(selectedId) : undefined;
  return (
    <group ref={modelRef} name="kf-model">
      {features.map((feature) => {
        const entry = meshes.get(feature.id);
        return bodies.has(feature.id) && feature.visible && entry ? <Solid key={feature.id} feature={feature} entry={entry} /> : null;
      })}
      {ghost && <Ghost entry={ghost} />}
    </group>
  );
}
