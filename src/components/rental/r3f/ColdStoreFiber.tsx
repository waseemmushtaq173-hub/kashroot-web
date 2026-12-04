'use client';

/**
 * ColdStoreFiber — the cold store drawn with React Three Fiber: the first step of moving the 3D onto the stack the owner chose
 * (Three.js + React Three Fiber + Drei, parts from Blender as GLB; see the 3D roadmap).
 *
 * The same store, to the centimetre: the scene comes from the same tested code as the classic view (storeScene buildScene →
 * buildStore buildShell / buildPlaces, the Blender parts kit from coldKit), mounted here as React Three Fiber primitives, so
 * every size is the owner's and every colour is the database's (cellsOf, from the map the booking screen reads).
 *
 * What it does so far: look round the store from outside (drag, pinch, scroll; booking starts looking down from above with
 * every roof off), tap a chamber to open it (owner and farmer views: its roof comes off), tap a free place to choose it — the same rules as the classic view (book: free, part-full or
 * already chosen; owner: any place not blocked). It draws only when something changes (on-demand frames) and frees all it
 * built when the store, the places or the view go.
 * What stays on the classic view for now: walking inside, the flight down to a place, pick from above, measuring, the guided
 * walk. Shown only when switched on (r3f/engine: `?engine=r3f`).
 *
 * For tests and checks, its box carries the counts (`data-chambers`, `data-places`), `data-ready` once drawn, and
 * `data-probe`: where on the box (0–1 across, 0–1 down) a tap lands on a free place the farmer may choose, found by aiming
 * the same ray a tap uses.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';

import type { Look } from '@/components/rental/placeLook';
import { cellsOf } from '@/components/rental/three/cells';
import { loadColdKitGeo, type ColdKitGeos } from '@/components/rental/three/coldKit';
import { buildPlaces, buildShell, disposeGroup, makeKit, sizeLabels, wx, wz, type Cell, type Origin, type PlacesState, type Shell } from '@/components/rental/three/buildStore';
import { buildScene, zonesForViewer, type StoreScene } from '@/components/rental/three/storeScene';
import type { Building, PreviewRows } from '@/lib/coldStore';
import type { ColdChamber } from '@/lib/db/coldMap';

type Mode = 'book' | 'owner' | 'view';

export interface ColdStoreFiberProps {
  chambers: ColdChamber[];
  stateOf: (c: ColdChamber, slot: string) => Look;
  roomOf: (c: ColdChamber, slot: string) => number;
  mode: Mode;
  onPlace?: (c: ColdChamber, slot: string, look: Look) => void;
  /** The open chamber's floor row (cold_chambers.id), or null. */
  active: string | null;
  onActive: (id: string) => void;
  /** The store's building (rental_listings.building); not given: the preview rows' own (owner wizard). */
  building?: Building | null;
  /** The farmer's name, shown over their own places. */
  mineName?: string;
}

/** Who may take a place in this view: the same rule as the classic one. */
function choosable(mode: Mode, cell: Cell): boolean {
  return mode === 'owner' ? cell.look !== 'blocked' : mode === 'book' && (cell.look === 'free' || cell.look === 'part' || cell.look === 'selected');
}

/** Hidden by itself or by something it hangs on (a roof taken off, a walk-only ceiling). */
function hidden(o: THREE.Object3D | null): boolean {
  for (let p = o; p; p = p.parent) if (!p.visible) return true;
  return false;
}

// three.js objects are changed in place (that is how a scene graph works); these plain functions do it, outside React's
// own values, so the React Compiler's rules about hook values hold.
function hideWalkOnly(shell: Shell) {
  shell.walkOnly.visible = false;
}
function showRoofs(shell: Shell, open: number) {
  for (const roof of shell.roofs) roof.visible = open >= 0 && roof.userData.chamber !== open;
}
function sizePlates(shell: Shell, places: PlacesState, cam: THREE.PerspectiveCamera, height: number) {
  const px = (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2))) / Math.max(1, height);
  const plates = [...shell.labels, ...places.labels];
  for (const s of plates) s.visible = !s.userData.size;
  sizeLabels(plates, cam, px);
}
type Orbit = { target: THREE.Vector3; maxDistance: number; update: () => void };
/**
 * Where the view starts, as in the classic one: booking looks down on the store from high above, tipped a little towards the
 * entrance (the stadium map: every chamber's places in sight); the other views stand back so the whole store and the names
 * over its chambers fit.
 */
function frameStore(cam: THREE.PerspectiveCamera, orbit: Orbit | null, scene: StoreScene, origin: Origin, width: number, height: number, fromAbove: boolean) {
  const b = scene.bounds;
  const h = scene.height + 1.5;
  const aspect = width / Math.max(1, height);
  const v = THREE.MathUtils.degToRad(cam.fov / 2);
  const hv = Math.atan(Math.tan(v) * aspect);
  const cx = wx(origin, b.x + b.w / 2);
  const cz = wz(origin, b.y + b.d / 2);
  let dist: number;
  let cy: number;
  if (fromAbove) {
    dist = Math.max((b.w * 0.56) / Math.tan(hv), (b.d * 0.62) / Math.tan(v)) + scene.height;
    cy = 0;
    cam.position.set(cx, dist * 0.98, cz + dist * 0.2);
  } else {
    dist = (0.5 * Math.hypot(b.w, b.d, h)) / Math.sin(Math.min(v, hv));
    const dir = new THREE.Vector3(0.3, aspect < 1 ? 1 : 0.72, 0.95).normalize();
    cy = Math.min(h, 12) * 0.22;
    cam.position.set(cx + dir.x * dist, cy + dir.y * dist, cz + dir.z * dist);
  }
  cam.far = Math.max(4000, dist * 10);
  cam.updateProjectionMatrix();
  if (orbit) {
    orbit.target.set(cx, cy, cz);
    orbit.maxDistance = dist * 3;
    orbit.update();
  } else cam.lookAt(cx, cy, cz);
}

export function ColdStoreFiber({ chambers, stateOf, roomOf, mode, onPlace, active, onActive, building, mineName }: ColdStoreFiberProps) {
  const shownBuilding = building !== undefined ? building : ((chambers as PreviewRows).building ?? null);
  // Built in a guard, as in the classic view: odd input opens an empty store, never a broken page.
  const scene = useMemo(() => {
    try {
      const built = buildScene(chambers, shownBuilding);
      return { ...built, zones: zonesForViewer(built.zones, mode) };
    } catch (err) {
      console.error('The store scene failed to build:', err instanceof Error ? err.message : err);
      return buildScene([], null);
    }
  }, [chambers, shownBuilding, mode]);
  const cells = useMemo(() => {
    try {
      return cellsOf(scene, stateOf, roomOf);
    } catch {
      return [];
    }
  }, [scene, stateOf, roomOf]);

  // The Blender parts kit, when it has come (the view draws at once with plain shapes, then dresses itself).
  const [protos, setProtos] = useState<ColdKitGeos | null>(null);
  useEffect(() => {
    let live = true;
    void loadColdKitGeo(THREE, '/models/coldstore_kit.glb', 8000).then((p) => {
      if (live && p) setProtos(p);
    });
    return () => {
      live = false;
    };
  }, []);

  const [phone] = useState(() => typeof window !== 'undefined' && (window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 640));
  const [ready, setReady] = useState(false);
  const [probe, setProbe] = useState('');

  return (
    <div
      data-testid="store-fiber"
      data-ready={ready ? 'true' : 'false'}
      data-chambers={scene.chambers.length}
      data-places={cells.length}
      data-probe={probe}
      className="relative w-full touch-none select-none overflow-hidden rounded-3xl bg-gradient-to-b from-[#BDD6E2] to-[#E4EFEA] ring-1 ring-slate-900/10"
      style={{ height: 'min(62vh, 520px)' }}
    >
      <Canvas
        frameloop="demand"
        dpr={[1, phone ? 1.5 : 2]}
        gl={{ antialias: !phone, powerPreference: phone ? 'low-power' : 'default' }}
        camera={{ fov: 45, near: 0.1, far: 4000, position: [30, 40, 60] }}
        onCreated={({ gl }) => {
          // Neutral tone mapping keeps paint the colour it is, as in the classic view.
          gl.toneMapping = THREE.NeutralToneMapping;
          gl.toneMappingExposure = 1;
          gl.outputColorSpace = THREE.SRGBColorSpace;
        }}
      >
        <hemisphereLight args={['#ffffff', '#b8b6ae', 1.9]} />
        <directionalLight color="#fff7ed" intensity={1.6} position={[40, 70, 30]} />
        <directionalLight color="#dbeafe" intensity={0.55} position={[50, 30, -40]} />
        {!phone && <StudioReflections />}
        <Store scene={scene} cells={cells} phone={phone} protos={protos} mode={mode} active={active} onActive={onActive} onPlace={onPlace} mineName={mineName} onReady={setReady} onProbe={setProbe} />
        <OrbitControls makeDefault enableDamping={false} maxPolarAngle={Math.PI * 0.49} minDistance={3} />
      </Canvas>
      {!ready && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center" role="status" aria-live="polite">
          <p className="rounded-xl bg-white/90 px-3 py-2 text-sm font-semibold text-slate-600">Drawing the cold store…</p>
        </div>
      )}
    </div>
  );
}

/** Faint studio reflections for steel and paint (a computer only: the prefiltered map is memory a phone is short of). */
function StudioReflections() {
  const { gl, scene, invalidate } = useThree();
  useEffect(() => {
    let live = true;
    let tex: THREE.Texture | null = null;
    void import('three/examples/jsm/environments/RoomEnvironment.js').then(({ RoomEnvironment }) => {
      if (!live) return;
      const pmrem = new THREE.PMREMGenerator(gl);
      tex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      pmrem.dispose();
      scene.environment = tex;
      scene.environmentIntensity = 0.35;
      invalidate();
    });
    return () => {
      live = false;
      if (scene.environment === tex) scene.environment = null;
      tex?.dispose();
    };
  }, [gl, scene, invalidate]);
  return null;
}

function Store({
  scene,
  cells,
  phone,
  protos,
  mode,
  active,
  onActive,
  onPlace,
  mineName,
  onReady,
  onProbe,
}: {
  scene: StoreScene;
  cells: Cell[];
  phone: boolean;
  protos: ColdKitGeos | null;
  mode: Mode;
  active: string | null;
  onActive: (id: string) => void;
  onPlace?: (c: ColdChamber, slot: string, look: Look) => void;
  mineName?: string;
  onReady: (on: boolean) => void;
  onProbe: (at: string) => void;
}) {
  const { camera, size, invalidate, controls, raycaster, gl } = useThree();

  // The materials and shared shapes, made once per view (again when the Blender kit arrives).
  const kit = useMemo(() => makeKit(THREE, phone, protos), [phone, protos]);
  useEffect(() => () => kit.dispose(), [kit]);

  const origin = useMemo<Origin>(() => ({ ox: scene.bounds.x + scene.bounds.w / 2, oy: scene.bounds.y + scene.bounds.d / 2 }), [scene]);

  const shell = useMemo<Shell>(() => buildShell(kit, scene, origin), [kit, scene, origin]);
  useEffect(() => {
    // From outside the ceilings, roof and lights are off (they are for walking), as in the classic view.
    hideWalkOnly(shell);
    return () => disposeGroup(THREE, kit, shell.group);
  }, [kit, shell]);

  const freeBy = useMemo(() => {
    const out = scene.chambers.map(() => 0);
    for (const c of cells) out[c.chamber] += c.free;
    return out;
  }, [scene, cells]);
  const places = useMemo<PlacesState>(() => buildPlaces(kit, scene, cells, origin, (i) => freeBy[i] ?? 0, mineName), [kit, scene, cells, origin, freeBy, mineName]);
  useEffect(() => () => disposeGroup(THREE, kit, places.group), [kit, places]);

  // Roofs, as in the classic view: booking looks into every chamber (all roofs off, so every place can be seen and chosen);
  // the other views open one chamber at a time (its roof off, the others on; none open: all off).
  const openIndex = useMemo(() => scene.chambers.findIndex((c) => c.floors.some((f) => f.row.id === active)), [scene, active]);
  useEffect(() => {
    showRoofs(shell, mode === 'book' ? -1 : openIndex);
    invalidate();
  }, [shell, openIndex, mode, invalidate]);

  // Stand back so the whole store fits (again for a new store or a new frame size; a place chosen keeps the camera).
  useEffect(() => {
    frameStore(camera as THREE.PerspectiveCamera, controls as unknown as Orbit | null, scene, origin, size.width, size.height, mode === 'book');
    invalidate();
  }, [camera, controls, scene, origin, size.width, size.height, invalidate, mode]);

  // Labels stay readable at any distance; the size labels are for walking.
  useFrame(() => sizePlates(shell, places, camera as THREE.PerspectiveCamera, size.height));

  // What a tap at a point of the view lands on: a place (first thing the ray meets that is not hidden), or else a chamber.
  const pickables = useMemo(() => new Map(places.picks.map((p) => [p.mesh as THREE.Object3D, p.cells])), [places]);
  const hitBoxes = useMemo(() => new Set<THREE.Object3D>(shell.hits), [shell]);
  const blockers = useMemo(() => new Set<THREE.Object3D>([...shell.roofs, ...shell.walls]), [shell]);
  const landOn = useCallback(
    (hits: THREE.Intersection[]): { cell: Cell | null; chamber: number | null } => {
      let chamber: number | null = null;
      for (const hit of hits) {
        if (hitBoxes.has(hit.object)) {
          if (chamber === null) chamber = hit.object.userData.chamber as number;
          continue;
        }
        if (hidden(hit.object)) continue;
        const list = pickables.get(hit.object);
        if (list && hit.instanceId !== undefined) {
          const cell = list[hit.instanceId];
          if (cell) return { cell, chamber: cell.chamber };
        }
        if (blockers.has(hit.object)) break; // a roof or a wall in front: the chamber, not a place behind it
      }
      return { cell: null, chamber };
    },
    [pickables, hitBoxes, blockers],
  );

  const onTap = useCallback(
    (e: ThreeEvent<MouseEvent>) => {
      e.stopPropagation();
      const { cell, chamber } = landOn(e.intersections as THREE.Intersection[]);
      if (cell) {
        const f = scene.chambers[cell.chamber]?.floors[cell.floor];
        if (!f) return;
        onActive(f.row.id);
        if (choosable(mode, cell)) onPlace?.(f.row, cell.slot, cell.look);
        return;
      }
      const c = chamber !== null ? scene.chambers[chamber] : null;
      if (c?.floors[0]) onActive(c.floors[0].row.id);
    },
    [landOn, scene, mode, onActive, onPlace],
  );

  // Drawn: say so, and find where a tap lands on a place the farmer may choose (for tests and checks), aiming the same ray.
  const probeAt = useCallback(() => {
    const cam = camera as THREE.PerspectiveCamera;
    cam.updateMatrixWorld();
    const m = new THREE.Matrix4();
    const at = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const ndc = new THREE.Vector2();
    const targets = [...shell.group.children, ...places.group.children];
    for (const { mesh, cells: list } of places.picks) {
      if (hidden(mesh)) continue;
      for (let i = 0; i < Math.min(list.length, mesh.count); i++) {
        const cell = list[i];
        if (!cell || !choosable(mode, cell) || cell.look === 'selected') continue;
        mesh.getMatrixAt(i, m);
        m.decompose(at, q, s);
        at.y += Math.abs(s.y) * 0.95;
        at.applyMatrix4(mesh.matrixWorld);
        const p = at.clone().project(cam);
        if (p.x < -0.9 || p.x > 0.9 || p.y < -0.9 || p.y > 0.9 || p.z > 1) continue;
        ndc.set(p.x, p.y);
        raycaster.setFromCamera(ndc, cam);
        const got = landOn(raycaster.intersectObjects(targets, true));
        if (got.cell === cell) return `${((p.x + 1) / 2).toFixed(4)},${((1 - p.y) / 2).toFixed(4)}`;
      }
    }
    return '';
  }, [camera, shell, places, mode, raycaster, landOn]);

  const settled = useRef(0);
  useEffect(() => {
    const t = window.setTimeout(() => {
      settled.current += 1;
      onProbe(probeAt());
      onReady(true);
    }, 60);
    return () => window.clearTimeout(t);
  }, [probeAt, onProbe, onReady, shell, places, size.width, size.height]);
  // After the farmer turns the view, the probe follows.
  useEffect(() => {
    const orbit = controls as unknown as { addEventListener: (t: string, f: () => void) => void; removeEventListener: (t: string, f: () => void) => void } | null;
    if (!orbit) return;
    const end = () => onProbe(probeAt());
    orbit.addEventListener('end', end);
    return () => orbit.removeEventListener('end', end);
  }, [controls, probeAt, onProbe]);

  // A lost graphics context (a phone short of memory) draws again when it comes back.
  useEffect(() => {
    const el = gl.domElement;
    const back = () => invalidate();
    el.addEventListener('webglcontextrestored', back);
    return () => el.removeEventListener('webglcontextrestored', back);
  }, [gl, invalidate]);

  return (
    <group onClick={onTap}>
      <primitive object={shell.group} />
      <primitive object={places.group} />
    </group>
  );
}
