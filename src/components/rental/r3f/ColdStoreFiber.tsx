'use client';

/**
 * ColdStoreFiber — the cold store drawn with React Three Fiber: the first step of moving the 3D onto the stack the owner chose
 * (Three.js + React Three Fiber + Drei, parts from Blender as GLB; see the 3D roadmap).
 *
 * The same store, to the centimetre: the scene comes from the same tested code as the classic view (storeScene buildScene →
 * buildStore buildShell / buildPlaces, the Blender parts kit from coldKit), mounted here as React Three Fiber primitives, so
 * every size is the owner's and every colour is the database's (cellsOf, from the map the booking screen reads).
 *
 * What it does so far:
 *   - Look round the store from outside (drag, pinch, scroll; booking starts looking down from above with every roof off), tap
 *     a chamber to open it (owner and farmer views: its roof comes off), tap a free place to choose it — the same rules as the
 *     classic view (book: free, part-full or already chosen; owner: any place not blocked).
 *   - Walk inside (view "walk"), as in the classic view: you start outside the main door at eye height; the round pad, the
 *     keys (W A S D, arrows) or a drag walk, turn and look; walls and stacks stop you (walk/walker); "Go to" a chamber's door,
 *     up and down its floors, the small map, measuring, and choosing the place the ring rests on or that you tap — only on the
 *     floor you stand on, and through no wall (r3f/walking).
 *   It draws only when something changes (on-demand frames) and frees all it built when the store, the places or the view go.
 * What stays on the classic view for now: the flight down to a place, pick from above, the guided walk. Shown only when
 * switched on (r3f/engine: `?engine=r3f`).
 *
 * For tests and checks, its box carries the counts (`data-chambers`, `data-places`), `data-ready` once drawn, `data-view`,
 * walking, `data-walker` (where the visitor stands: "x,y,floor,heading", the building's metres), and, when asked with a
 * `kr:probe` event on the box, `data-probe`: where on the box (0–1 across, 0–1 down) a tap lands on a free place the farmer
 * may choose, found by aiming the same ray a tap uses (only when asked: it is work a phone need not do).
 */
import { useCallback, useEffect, useEffectEvent, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { DoorOpen } from 'lucide-react';
import * as THREE from 'three';

import type { Look } from '@/components/rental/placeLook';
import { applyLook, FOV, hangLamps, labelsBehindWalls, lookBy, measureOf, newWalker, onMyFloor, placeEye, REACH, setFov, sharpness, showWalkOnly, stepWalker, toDoor, toFloor, underRing, whereOf, worldOf, type Me } from '@/components/rental/r3f/walking';
import { cellsOf, placeText } from '@/components/rental/three/cells';
import { loadColdKitGeo, type ColdKitGeos } from '@/components/rental/three/coldKit';
import { buildPlaces, buildShell, disposeGroup, makeKit, sizeLabels, wx, wz, type Cell, type Origin, type PlacesState, type Shell } from '@/components/rental/three/buildStore';
import { buildScene, zonesForViewer, type StoreScene } from '@/components/rental/three/storeScene';
import { drawMiniMap } from '@/components/rental/walk/miniMap';
import { noInput, usePageZoom, WalkHud, type Measure, type Press, type Target, type WalkInput, type Where } from '@/components/rental/walk/WalkHud';
import type { Walker } from '@/components/rental/walk/walker';
import type { Building, PreviewRows } from '@/lib/coldStore';
import type { ColdChamber } from '@/lib/db/coldMap';

type Mode = 'book' | 'owner' | 'view';
export type FiberView = 'orbit' | 'walk';

/** What the page can ask of the walk: kept by the walk itself (WalkInside), inside the 3D. */
interface WalkApi {
  /** Draw the next frame (something is held down). */
  kick: () => void;
  /** To the main door (null), or to a chamber's door. */
  toDoor: (index: number | null) => void;
  goFloor: (n: number) => void;
  /** Choose the place the ring rests on. */
  choose: () => void;
  measure: (on: boolean) => void;
  mark: () => void;
  /** Say again where you are (the small map has just appeared). */
  showWhere: () => void;
  /** Find where a tap lands on a free place (tests and checks: the box's `kr:probe` event). */
  probe: () => void;
}

/** Keys while walking: W A S D or arrows to walk, ← → (Q E) to turn, R F to look up and down. */
const KEYS: Record<string, keyof WalkInput> = {
  w: 'fwd', arrowup: 'fwd', s: 'back', arrowdown: 'back', a: 'left', d: 'right',
  arrowleft: 'turnL', q: 'turnL', arrowright: 'turnR', e: 'turnR', r: 'up', pageup: 'up', f: 'down', pagedown: 'down',
};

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
  /** Look round from outside (orbit, the default) or walk inside. */
  view?: FiberView;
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
function showRoofs(shell: Shell, open: number) {
  for (const roof of shell.roofs) roof.visible = open >= 0 && roof.userData.chamber !== open;
}
function sizePlates(shell: Shell, places: PlacesState, cam: THREE.PerspectiveCamera, height: number, sizes: boolean) {
  const px = (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2))) / Math.max(1, height);
  const plates = [...shell.labels, ...places.labels];
  for (const s of plates) s.visible = sizes || !s.userData.size;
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

export function ColdStoreFiber({ chambers, stateOf, roomOf, mode, onPlace, active, onActive, building, mineName, view = 'orbit' }: ColdStoreFiberProps) {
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

  // ── Walking ──
  const walking = view === 'walk';
  const host = useRef<HTMLDivElement>(null);
  const walkRef = useRef<WalkApi>(null);
  const inputRef = useRef<WalkInput>(noInput());
  const mapRef = useRef<HTMLCanvasElement>(null);
  const [where, setWhere] = useState<Where>({ text: 'You are outside the main door.', chamber: -1, level: 1, floors: 1 });
  const [target, setTarget] = useState<Target | null>(null);
  const [measure, setMeasure] = useState<Measure | null>(null);
  const zoom = usePageZoom();
  const big = zoom > 1.3;
  const press = useCallback<Press>((k, on) => {
    inputRef.current[k] = on;
    if (on) walkRef.current?.kick();
  }, []);
  const onKey = (on: boolean) => (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!walking) return;
    if (/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test((e.target as HTMLElement).tagName)) return;
    const k = KEYS[e.key.toLowerCase()];
    if (!k) return;
    e.preventDefault();
    press(k, on);
  };
  // Nothing stays held down when the window loses the keys.
  useEffect(() => {
    const clear = () => Object.assign(inputRef.current, noInput());
    window.addEventListener('blur', clear);
    return () => window.removeEventListener('blur', clear);
  }, []);
  // The small map is drawn into the walk's buttons, which appear once the view is ready.
  useEffect(() => {
    if (walking && ready) walkRef.current?.showWhere();
  }, [walking, ready]);
  // Where the visitor stands, and where a tap chooses a free place, for tests and checks: written straight onto the box (no
  // redraw of the page); the place only when asked.
  const onWalker = useCallback((at: string) => {
    if (host.current) host.current.dataset.walker = at;
  }, []);
  const onProbe = useCallback((at: string) => {
    if (host.current) host.current.dataset.probe = at;
  }, []);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const ask = () => walkRef.current?.probe();
    el.addEventListener('kr:probe', ask);
    return () => el.removeEventListener('kr:probe', ask);
  }, []);
  const openIndex = scene.chambers.findIndex((c) => c.floors.some((f) => f.row.id === active));
  const chip = (on: boolean) => `inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-xl px-3 text-sm font-semibold transition ${on ? 'bg-forest text-white' : 'bg-forest-soft text-forest-deep ring-1 ring-[#CFE0D6] hover:bg-forest-soft'}`;

  return (
    <div className="space-y-2">
      {walking && mode === 'book' && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl bg-forest-soft px-4 py-2.5 text-base font-semibold text-forest-deep ring-1 ring-[#CFE0D6]">
          <span>1. Walk up to a stack.</span>
          <span>2. Tap a free stack to choose it.</span>
          <span>3. Press Book & pay now.</span>
        </p>
      )}
      {walking && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Walk to">
          <button type="button" onClick={() => walkRef.current?.toDoor(null)} className={chip(false)}>
            <DoorOpen className="h-4 w-4" aria-hidden /> Back to the main door
          </button>
          {scene.chambers.map((c) => (
            <button
              key={c.key}
              type="button"
              aria-pressed={openIndex === c.index}
              onClick={() => {
                const row = c.floors[0]?.row;
                if (row && openIndex !== c.index) onActive(row.id);
                walkRef.current?.toDoor(c.index);
              }}
              className={chip(openIndex === c.index)}
            >
              Go to {c.name}
            </button>
          ))}
        </div>
      )}
      <div
        ref={host}
        data-testid="store-fiber"
        data-ready={ready ? 'true' : 'false'}
        data-chambers={scene.chambers.length}
        data-places={cells.length}
        data-view={view}
        tabIndex={walking ? 0 : -1}
        aria-label={walking ? 'Walking inside the cold store. Use the arrows to walk and turn, drag to look around.' : undefined}
        onKeyDown={onKey(true)}
        onKeyUp={onKey(false)}
        onPointerDown={(e) => {
          // A finger on the picture (not on a button over it): the keys walk from here on.
          if (walking && e.target instanceof HTMLCanvasElement) host.current?.focus({ preventScroll: true });
        }}
        className="relative w-full touch-none select-none overflow-hidden rounded-3xl bg-gradient-to-b from-[#BDD6E2] to-[#E4EFEA] outline-none ring-1 ring-slate-900/10 focus-visible:ring-2 focus-visible:ring-forest-mid"
        style={{ height: walking ? (big ? 'min(78vh, 1050px)' : 'min(70vh, 560px)') : 'min(62vh, 520px)' }}
      >
        <Canvas
          frameloop="demand"
          dpr={[1, phone ? 1.5 : 2]}
          gl={{ antialias: !phone, powerPreference: phone ? 'low-power' : 'default' }}
          camera={{ fov: FOV.orbit, near: 0.1, far: 4000, position: [30, 40, 60] }}
          onCreated={({ gl }) => {
            // Neutral tone mapping keeps paint the colour it is, as in the classic view.
            gl.toneMapping = THREE.NeutralToneMapping;
            gl.toneMappingExposure = 1;
            gl.outputColorSpace = THREE.SRGBColorSpace;
          }}
        >
          {/* Sky light: strong from outside (the roof is off); much softer when walking, where the lights inside carry the room. */}
          <hemisphereLight args={['#ffffff', '#b8b6ae', 1.9]} intensity={walking ? 0.8 : 1.9} />
          <directionalLight color="#fff7ed" intensity={1.6} position={[40, 70, 30]} />
          <directionalLight color="#dbeafe" intensity={0.55} position={[50, 30, -40]} />
          {!phone && <StudioReflections />}
          <Store
            scene={scene}
            cells={cells}
            phone={phone}
            protos={protos}
            mode={mode}
            active={active}
            onActive={onActive}
            onPlace={onPlace}
            mineName={mineName}
            onReady={setReady}
            onProbe={onProbe}
            walking={walking}
            walkRef={walkRef}
            inputRef={inputRef}
            mapRef={mapRef}
            onWhere={setWhere}
            onTarget={setTarget}
            onMeasure={setMeasure}
            onWalker={onWalker}
          />
          {/* Walking, the walker's own eyes move the camera: no turning the store round. */}
          {!walking && <OrbitControls makeDefault enableDamping={false} maxPolarAngle={Math.PI * 0.49} minDistance={3} />}
        </Canvas>
        {!ready && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center" role="status" aria-live="polite">
            <p className="rounded-xl bg-white/90 px-3 py-2 text-sm font-semibold text-slate-600">Drawing the cold store…</p>
          </div>
        )}
        {walking && ready && (
          <WalkHud
            press={press}
            where={where}
            onFloor={(n) => walkRef.current?.goFloor(n)}
            target={target}
            onChoose={() => walkRef.current?.choose()}
            mapRef={mapRef}
            mode={mode}
            zoom={zoom}
            unit={scene.unit}
            measure={measure}
            onMeasure={(on) => walkRef.current?.measure(on)}
            onMark={() => walkRef.current?.mark()}
          />
        )}
      </div>
      {walking && (
        <p className="text-xs text-slate-600">
          Walk with the round pad: slide your thumb up to walk, sideways to turn (or the keys W A S D, ← →) · drag to look around ·{' '}
          {mode === 'book' ? 'tap a free place in front of you, or aim the ring at it, to choose it.' : mode === 'owner' ? 'tap a stack to see whose it is.' : 'your stacks are forest green under a gold light.'}
        </p>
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

/** What a tap or the ring lands on: a place (the first thing met that is not hidden), or else a chamber (from outside). */
type LandOn = (hits: THREE.Intersection[], walker: Me | null) => { cell: Cell | null; chamber: number | null };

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
  walking,
  walkRef,
  inputRef,
  mapRef,
  onWhere,
  onTarget,
  onMeasure,
  onWalker,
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
  walking: boolean;
  walkRef: RefObject<WalkApi | null>;
  inputRef: RefObject<WalkInput>;
  mapRef: RefObject<HTMLCanvasElement | null>;
  onWhere: (w: Where) => void;
  onTarget: (t: Target | null) => void;
  onMeasure: (m: Measure | null) => void;
  onWalker: (at: string) => void;
}) {
  const { camera, size, invalidate, controls, raycaster, gl, scene: world3 } = useThree();
  // The visitor, while walking (kept between walks: each walk starts at the main door).
  const meRef = useRef<Me>(newWalker());

  // The materials and shared shapes, made once per view (again when the Blender kit arrives).
  const kit = useMemo(() => makeKit(THREE, phone, protos), [phone, protos]);
  useEffect(() => () => kit.dispose(), [kit]);

  const origin = useMemo<Origin>(() => ({ ox: scene.bounds.x + scene.bounds.w / 2, oy: scene.bounds.y + scene.bounds.d / 2 }), [scene]);

  const shell = useMemo<Shell>(() => buildShell(kit, scene, origin), [kit, scene, origin]);
  useEffect(() => () => disposeGroup(THREE, kit, shell.group), [kit, shell]);
  // Ceilings, the hall's roof and its lights only when walking: from outside the roof is off so you can look in.
  useEffect(() => {
    showWalkOnly(shell, walking);
    invalidate();
  }, [shell, walking, invalidate]);

  const freeBy = useMemo(() => {
    const out = scene.chambers.map(() => 0);
    for (const c of cells) out[c.chamber] += c.free;
    return out;
  }, [scene, cells]);
  const places = useMemo<PlacesState>(() => buildPlaces(kit, scene, cells, origin, (i) => freeBy[i] ?? 0, mineName), [kit, scene, cells, origin, freeBy, mineName]);
  useEffect(() => () => disposeGroup(THREE, kit, places.group), [kit, places]);
  // Labels: on top of everything from outside; walking, hidden behind walls like real signs.
  useEffect(() => {
    labelsBehindWalls([shell.group, places.group], walking);
    invalidate();
  }, [shell, places, walking, invalidate]);

  // Roofs, as in the classic view: booking looks into every chamber (all roofs off, so every place can be seen and chosen);
  // the other views open one chamber at a time (its roof off, the others on; none open: all off). Walking, the ceilings stand in.
  const openIndex = useMemo(() => scene.chambers.findIndex((c) => c.floors.some((f) => f.row.id === active)), [scene, active]);
  useEffect(() => {
    showRoofs(shell, walking || mode === 'book' ? -1 : openIndex);
    invalidate();
  }, [shell, openIndex, mode, walking, invalidate]);

  // Stand back so the whole store fits (again for a new store, a new frame size, or back from walking; a place chosen keeps
  // the camera). Walking, the visitor's eyes are the camera.
  useEffect(() => {
    if (walking) return;
    frameStore(camera as THREE.PerspectiveCamera, controls as unknown as Orbit | null, scene, origin, size.width, size.height, mode === 'book');
    invalidate();
  }, [camera, controls, scene, origin, size.width, size.height, invalidate, mode, walking]);

  // Labels stay readable at any distance; the size labels are for walking. The light and haze of the mode.
  useFrame(() => {
    sizePlates(shell, places, camera as THREE.PerspectiveCamera, size.height, walking);
    applyLook(gl, world3, walking);
  });

  // What a tap at a point of the view lands on: a place (first thing the ray meets that is not hidden), or else a chamber.
  // Walking: within reach, only on the floor you stand on, and never through a wall.
  const pickables = useMemo(() => new Map(places.picks.map((p) => [p.mesh as THREE.Object3D, p.cells])), [places]);
  const hitBoxes = useMemo(() => new Set<THREE.Object3D>(shell.hits), [shell]);
  const blockers = useMemo(() => new Set<THREE.Object3D>([...shell.roofs, ...shell.walls]), [shell]);
  const landOn = useCallback<LandOn>(
    (hits, walker) => {
      let chamber: number | null = null;
      for (const hit of hits) {
        if (walker && hit.distance > REACH) break;
        if (hitBoxes.has(hit.object)) {
          if (!walker && chamber === null) chamber = hit.object.userData.chamber as number;
          continue;
        }
        if (hidden(hit.object)) continue;
        const list = pickables.get(hit.object);
        if (list && hit.instanceId !== undefined) {
          const cell = list[hit.instanceId];
          if (cell && (!walker || onMyFloor(cell, walker))) return { cell, chamber: cell.chamber };
          continue;
        }
        if (blockers.has(hit.object)) break; // a roof or a wall in front: the chamber, not a place behind it
      }
      return { cell: null, chamber };
    },
    [pickables, hitBoxes, blockers],
  );

  // A place tapped or aimed at: its chamber opens, and the place is chosen (or taken off) when this view may.
  const act = useCallback(
    (cell: Cell) => {
      const f = scene.chambers[cell.chamber]?.floors[cell.floor];
      if (!f) return;
      onActive(f.row.id);
      if (choosable(mode, cell)) onPlace?.(f.row, cell.slot, cell.look);
    },
    [scene, mode, onActive, onPlace],
  );

  const onTap = useCallback(
    (e: ThreeEvent<MouseEvent>) => {
      e.stopPropagation();
      // A drag (turning the store, or looking round while walking) is not a tap.
      if (e.delta > 6) return;
      const walker = walking ? meRef.current : null;
      const { cell, chamber } = landOn(e.intersections as THREE.Intersection[], walker);
      if (cell) return act(cell);
      const c = !walker && chamber !== null ? scene.chambers[chamber] : null;
      if (c?.floors[0]) onActive(c.floors[0].row.id);
    },
    [landOn, act, scene, onActive, walking],
  );

  // Where a tap lands on a place the farmer may choose (for tests and checks), aiming the same ray.
  const probeAt = useCallback(() => {
    const cam = camera as THREE.PerspectiveCamera;
    cam.updateMatrixWorld();
    const walker = walking ? meRef.current : null;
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
        if (walker && !onMyFloor(cell, walker)) continue;
        mesh.getMatrixAt(i, m);
        m.decompose(at, q, s);
        // Its top first (as seen from above), then lower down (as seen standing in front of it).
        for (const up of walker ? [0.95, 0.5, 0.2] : [0.95]) {
          const p = at.clone();
          p.y += Math.abs(s.y) * up;
          p.applyMatrix4(mesh.matrixWorld).project(cam);
          if (p.x < -0.9 || p.x > 0.9 || p.y < -0.9 || p.y > 0.9 || p.z > 1) continue;
          ndc.set(p.x, p.y);
          raycaster.setFromCamera(ndc, cam);
          const got = landOn(raycaster.intersectObjects(targets, true), walker);
          if (got.cell === cell) return `${((p.x + 1) / 2).toFixed(4)},${((1 - p.y) / 2).toFixed(4)}`;
        }
      }
    }
    return '';
  }, [camera, shell, places, mode, raycaster, landOn, walking]);
  const reprobe = useCallback(() => onProbe(probeAt()), [onProbe, probeAt]);

  // Drawn: say so.
  useEffect(() => {
    const t = window.setTimeout(() => onReady(true), 60);
    return () => window.clearTimeout(t);
  }, [onReady, shell, places]);

  // A lost graphics context (a phone short of memory) draws again when it comes back.
  useEffect(() => {
    const el = gl.domElement;
    const back = () => invalidate();
    el.addEventListener('webglcontextrestored', back);
    return () => el.removeEventListener('webglcontextrestored', back);
  }, [gl, invalidate]);

  return (
    <>
      <group onClick={onTap}>
        <primitive object={shell.group} />
        <primitive object={places.group} />
      </group>
      <WalkInside
        walking={walking}
        scene={scene}
        cells={cells}
        origin={origin}
        shell={shell}
        places={places}
        mode={mode}
        meRef={meRef}
        landOn={landOn}
        act={act}
        reprobe={reprobe}
        walkRef={walkRef}
        inputRef={inputRef}
        mapRef={mapRef}
        onWhere={onWhere}
        onTarget={onTarget}
        onMeasure={onMeasure}
        onWalker={onWalker}
      />
    </>
  );
}

/**
 * The walk inside: the camera at the visitor's eyes, moved each frame by what is held down (the round pad, the keys) or by a
 * drag; where you are in words and on the small map, the place the ring in the middle rests on, the measure tool, and the two
 * lights that follow you. Always there (its lights keep the number of lights the same); it acts only while walking.
 */
function WalkInside({
  walking,
  scene,
  cells,
  origin,
  shell,
  places,
  mode,
  meRef,
  landOn,
  act,
  reprobe,
  walkRef,
  inputRef,
  mapRef,
  onWhere,
  onTarget,
  onMeasure,
  onWalker,
}: {
  walking: boolean;
  scene: StoreScene;
  cells: Cell[];
  origin: Origin;
  shell: Shell;
  places: PlacesState;
  mode: Mode;
  meRef: RefObject<Me>;
  landOn: LandOn;
  act: (cell: Cell) => void;
  reprobe: () => void;
  walkRef: RefObject<WalkApi | null>;
  inputRef: RefObject<WalkInput>;
  mapRef: RefObject<HTMLCanvasElement | null>;
  onWhere: (w: Where) => void;
  onTarget: (t: Target | null) => void;
  onMeasure: (m: Measure | null) => void;
  onWalker: (at: string) => void;
}) {
  const { camera, gl, invalidate, viewport } = useThree();
  const world = useMemo(() => worldOf(scene, cells), [scene, cells]);
  const lampA = useRef<THREE.PointLight>(null);
  const lampB = useRef<THREE.PointLight>(null);
  // What was last told to the page (so React hears only of changes), the ring's place, the measure tool and the frame clock.
  const said = useRef({ where: '', target: '', measure: '', aimAt: 0, last: 0, moving: false, measuring: false });
  // How sharp this device can draw while moving (sharpness).
  const pace = useRef({ slow: 0, ratio: 1 });
  const aimed = useRef<Cell | null>(null);
  const mark = useRef<Walker | null>(null);
  const drag = useRef<{ x: number; y: number; id: number; heading: number; pitch: number; moved: boolean } | null>(null);

  const tellMeasure = useCallback(() => {
    const s = said.current;
    if (!s.measuring) return;
    const next = measureOf(world, meRef.current, mark.current);
    const key = JSON.stringify(next);
    if (key === s.measure) return;
    s.measure = key;
    onMeasure(next);
  }, [world, meRef, onMeasure]);
  const tellWhere = useCallback(() => {
    const me = meRef.current;
    const w = whereOf(scene, me);
    const key = `${w.text}|${w.chamber}|${w.level}|${w.floors}`;
    if (key !== said.current.where) {
      said.current.where = key;
      onWhere(w);
    }
    if (mapRef.current) drawMiniMap(mapRef.current, scene, me, me.heading, me.level, me.inside);
    tellMeasure();
  }, [scene, meRef, mapRef, onWhere, tellMeasure]);
  // The ring in the middle: what it rests on (at most every 120 ms while moving; exactly, once still).
  const aim = useCallback(
    (force: boolean) => {
      const s = said.current;
      const now = performance.now();
      if (!force && now - s.aimAt < 120) return;
      s.aimAt = now;
      const { cell } = landOn(underRing(camera, shell, places), meRef.current);
      aimed.current = cell;
      const next: Target | null = cell ? { key: `${cell.chamber}:${cell.floor}:${cell.slot}:${cell.look}:${cell.free}`, text: placeText(scene.chambers[cell.chamber], cell), can: choosable(mode, cell), chosen: cell.look === 'selected' } : null;
      const key = next ? `${next.key}|${next.can}` : '';
      if (key === s.target) return;
      s.target = key;
      onTarget(next);
    },
    [camera, shell, places, landOn, meRef, scene, mode, onTarget],
  );
  /** The visitor moved: the eyes, the lights, the words and the map follow, and a frame is drawn. */
  const moved = useCallback(() => {
    const me = meRef.current;
    placeEye(camera, scene, origin, me);
    hangLamps([lampA.current, lampB.current], scene, origin, me, true);
    tellWhere();
    onWalker(`${me.x.toFixed(2)},${me.y.toFixed(2)},${me.level},${me.heading.toFixed(3)}`);
    invalidate();
  }, [camera, scene, origin, meRef, tellWhere, onWalker, invalidate]);
  /** The visitor stopped (or jumped to a door): exactly what the ring rests on, and the measure. */
  const settled = useCallback(() => {
    aim(true);
    tellMeasure();
  }, [aim, tellMeasure]);

  // Starting a walk: at the main door, nothing held down, the wider eyes. Leaving it: the lights go dark.
  const begin = useEffectEvent(() => {
    setFov(camera, walking ? FOV.walk : FOV.orbit);
    if (!walking) {
      hangLamps([lampA.current, lampB.current], scene, origin, meRef.current, false);
      invalidate();
      return;
    }
    Object.assign(inputRef.current, noInput());
    toDoor(meRef.current, scene, world, null);
    moved();
    settled();
  });
  useEffect(() => begin(), [walking, scene]);
  // A place chosen or taken off while walking: the ring says so at once.
  const refresh = useEffectEvent(() => {
    if (walking) settled();
  });
  useEffect(() => refresh(), [places]);

  // Each frame while something is held down: walk, turn and look at real speed, even on a slow phone (walk() goes in small
  // steps, so walls still stop you), then ask for the next frame.
  useFrame(() => {
    if (!walking) return;
    const s = said.current;
    const now = performance.now();
    const gap = s.last ? (now - s.last) / 1000 : 0;
    const dt = s.last ? Math.min(0.2, gap) : 1 / 60;
    const busy = stepWalker(meRef.current, inputRef.current, world, dt);
    sharpness(gl, viewport.dpr, pace.current, busy || drag.current?.moved === true, gap);
    if (busy) {
      s.last = now;
      s.moving = true;
      moved();
      aim(false);
    } else {
      s.last = 0;
      if (s.moving) {
        s.moving = false;
        settled();
        invalidate(); // one more frame, sharp again
      }
    }
  });

  // Drag to look round (a tap still chooses: the 3D's own tap handler skips drags).
  useEffect(() => {
    if (!walking) return;
    const el = gl.domElement;
    const down = (e: PointerEvent) => {
      const me = meRef.current;
      drag.current = { x: e.clientX, y: e.clientY, id: e.pointerId, heading: me.heading, pitch: me.pitch, moved: false };
    };
    const move = (e: PointerEvent) => {
      const d = drag.current;
      if (!d || e.pointerId !== d.id) return;
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      if (!d.moved && Math.hypot(dx, dy) <= 6) return;
      d.moved = true;
      lookBy(meRef.current, d, dx, dy, el.clientWidth);
      moved();
      aim(false);
    };
    const up = (e: PointerEvent) => {
      const d = drag.current;
      if (!d || e.pointerId !== d.id) return;
      drag.current = null;
      if (!d.moved) return;
      settled();
      invalidate(); // sharp again
    };
    const cancel = () => (drag.current = null);
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', cancel);
    return () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', cancel);
    };
  }, [walking, gl, meRef, moved, aim, settled, invalidate]);

  useImperativeHandle(
    walkRef,
    () => ({
      kick: () => invalidate(),
      toDoor: (index) => {
        if (!walking) return;
        toDoor(meRef.current, scene, world, index);
        moved();
        settled();
      },
      goFloor: (n) => {
        if (!walking || !toFloor(meRef.current, scene, world, n)) return;
        moved();
        settled();
      },
      choose: () => {
        if (aimed.current) act(aimed.current);
      },
      measure: (on) => {
        said.current.measuring = on;
        said.current.measure = '';
        mark.current = null;
        if (on) tellMeasure();
        else onMeasure(null);
      },
      mark: () => {
        const me = meRef.current;
        mark.current = { x: me.x, y: me.y, level: me.level, inside: me.inside };
        tellMeasure();
      },
      showWhere: () => {
        said.current.where = '';
        if (walking) tellWhere();
      },
      probe: reprobe,
    }),
    [walking, invalidate, meRef, scene, world, moved, settled, act, tellMeasure, onMeasure, tellWhere, reprobe],
  );

  return (
    <>
      <pointLight ref={lampA} color="#fffaf2" intensity={0} distance={18} decay={1.5} />
      <pointLight ref={lampB} color="#fffaf2" intensity={0} distance={18} decay={1.5} />
    </>
  );
}
