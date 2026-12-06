/**
 * Walking inside, for the React Three Fiber view (r3f/ColdStoreFiber): a visitor at eye height, moved by the same tested rules
 * as the classic walk (walk/walker: walls and stacks stop you, door openings let you through, an upper floor only inside its
 * chamber). The numbers are the classic view's too: the pace, how fast you turn and look, the field of view, the two lights
 * that hang over you and the faint haze far down a long room.
 *
 * Plain functions over three.js objects and the walker, so the React components only hand them objects (React's rules about
 * hook values hold: nothing here is a hook).
 */
import * as THREE from 'three';

import { wx, wz, type Cell, type Origin, type PlacesState, type Shell } from '@/components/rental/three/buildStore';
import { chamberAt, EYE, insideDoor, midOf, startPoint, type StoreScene, type Vec } from '@/components/rental/three/storeScene';
import type { Measure, WalkInput, Where } from '@/components/rental/walk/WalkHud';
import { aheadOf, canStand, walk, WALK_SPEED, walkWorld, type Walker, type WalkWorld } from '@/components/rental/walk/walker';

/** The visitor: where they stand, which way they face and look, and how long they have been walking (a softer first step). */
export type Me = Walker & { heading: number; pitch: number; held: number };

/** Field of view: looking at the whole store, and walking (wider, as your eyes see). */
export const FOV = { orbit: 45, walk: 68 } as const;
/** Turning and looking, radians a second; how far up or down you can look. */
const TURN = 2.4;
const LOOK = 1.1;
const PITCH = 1.05;
/** How far away a place can be chosen while walking (metres). */
export const REACH = 40;
/** Walking: a faint, neutral haze far down the long rooms, for depth. */
const HAZE = new THREE.Fog('#E4E8EB', 40, 160);

export const newWalker = (): Me => ({ x: 0, y: 0, level: 1, inside: -1, heading: Math.PI / 2, pitch: -0.08, held: 0 });

/** The world to walk in: a stack on a place (booked, yours, shared, or a blocked bay of boxes) stops you; an empty place does not. */
export function worldOf(scene: StoreScene, cells: Cell[]): WalkWorld {
  const stops = new Set<string>();
  for (const c of cells) {
    const ch = scene.chambers[c.chamber];
    if (c.look === 'booked' || c.look === 'mine' || c.look === 'part' || (c.look === 'blocked' && ch?.storage === 'boxes')) stops.add(`${c.chamber}:${c.floor}:${c.place}`);
  }
  return walkWorld(scene, (ci, fi, pi) => stops.has(`${ci}:${fi}:${pi}`));
}

function standAt(me: Me, p: Vec, heading: number) {
  me.x = p.x;
  me.y = p.y;
  me.level = 1;
  me.inside = -1;
  me.heading = heading;
  me.pitch = -0.08;
  me.held = 0;
}

/** Stand outside the main door facing in (index null), or in front of a chamber's door facing it. */
export function toDoor(me: Me, scene: StoreScene, world: WalkWorld, index: number | null) {
  if (index === null) {
    const st = startPoint(scene);
    standAt(me, st.at, Math.atan2(st.facing.y, st.facing.x));
    return;
  }
  const c = scene.chambers[index];
  if (!c) return;
  const m = c.door ? midOf(c.door) : { x: c.rect.x + c.rect.w / 2, y: c.rect.y };
  const heading = Math.atan2(c.inward.y, c.inward.x);
  for (const back of [1.4, 1.0, 2.2, 0.7]) {
    const p = { x: m.x - c.inward.x * back, y: m.y - c.inward.y * back };
    if (canStand(world, p, 1, -1)) return standAt(me, p, heading);
  }
  standAt(me, insideDoor(c), heading);
}

/** Up or down to floor n of the chamber you stand in (just inside its door when where you stand is taken up there). */
export function toFloor(me: Me, scene: StoreScene, world: WalkWorld, n: number): boolean {
  const ci = me.inside >= 0 ? me.inside : chamberAt(scene, me);
  const c = scene.chambers[ci];
  if (!c || n < 1 || n > c.floors.length) return false;
  const inside = n > 1 ? ci : -1;
  if (!canStand(world, me, n, inside)) {
    const p = insideDoor(c, 0.9);
    me.x = p.x;
    me.y = p.y;
    me.heading = Math.atan2(c.inward.y, c.inward.x);
  }
  me.level = n;
  me.inside = inside;
  return true;
}

/** Eye height: 1.6 m over the floor you stand on. */
function eyeY(scene: StoreScene, me: Me): number {
  if (me.level <= 1 || me.inside < 0) return EYE;
  return (scene.chambers[me.inside]?.floors[me.level - 1]?.z0 ?? 0) + EYE;
}

/** The camera at the visitor's eyes. Heading (building frame) → camera yaw: forward is (cos h, 0, −sin h) in the world. */
export function placeEye(cam: THREE.Camera, scene: StoreScene, origin: Origin, me: Me) {
  cam.position.set(wx(origin, me.x), eyeY(scene, me), wz(origin, me.y));
  cam.rotation.set(me.pitch, Math.atan2(-Math.cos(me.heading), Math.sin(me.heading)), 0, 'YXZ');
  cam.updateMatrixWorld();
}

export function setFov(cam: THREE.Camera, fov: number) {
  const c = cam as THREE.PerspectiveCamera;
  if (!c.isPerspectiveCamera || c.fov === fov) return;
  c.fov = fov;
  c.updateProjectionMatrix();
}

/** One step of walking, turning and looking for what is held down. Returns whether anything moved. */
export function stepWalker(me: Me, i: WalkInput, world: WalkWorld, dt: number): boolean {
  let busy = false;
  const turn = (i.turnL ? 1 : 0) - (i.turnR ? 1 : 0);
  if (turn) {
    me.heading += turn * TURN * dt;
    busy = true;
  }
  const look = (i.up ? 1 : 0) - (i.down ? 1 : 0);
  if (look) {
    me.pitch = Math.max(-PITCH, Math.min(PITCH, me.pitch + look * LOOK * dt));
    busy = true;
  }
  const go = (i.fwd ? 1 : 0) - (i.back ? 1 : 0);
  const side = (i.left ? 1 : 0) - (i.right ? 1 : 0);
  if (go || side) {
    me.held += dt;
    // An unhurried walk, as in the real store (a softer first step).
    const speed = Math.min(WALK_SPEED, 1.2 + me.held * 4);
    const hx = Math.cos(me.heading);
    const hy = Math.sin(me.heading);
    walk(world, me, (hx * go - hy * side) * speed * dt, (hy * go + hx * side) * speed * dt);
    busy = true;
  } else me.held = 0;
  return busy;
}

/** Drag the view: like turning your head (the store moves with your finger). */
export function lookBy(me: Me, from: { heading: number; pitch: number }, dx: number, dy: number, width: number) {
  const k = 3.2 / Math.max(300, width);
  me.heading = from.heading + dx * k;
  me.pitch = Math.max(-PITCH, Math.min(PITCH, from.pitch + dy * k));
}

/** Walking, only the places of the floor you stand on can be chosen (the grating between floors is see-through). */
export function onMyFloor(cell: Cell, me: Me): boolean {
  return cell.floor === me.level - 1 && (me.level === 1 || cell.chamber === me.inside);
}

/** Where the visitor is, in words. */
export function whereOf(scene: StoreScene, me: Me): Where {
  const ci = me.inside >= 0 ? me.inside : chamberAt(scene, me);
  const c = ci >= 0 ? scene.chambers[ci] : null;
  const h = scene.hall;
  const inHall = me.x >= h.x && me.x <= h.x + h.w && me.y >= h.y && me.y <= h.y + h.d;
  const text = c
    ? `You are in ${c.name}${c.floors.length > 1 ? ` · Floor ${me.level}` : ''}.`
    : scene.building
      ? inHall
        ? 'You are inside the building, in the passage.'
        : 'You are outside the building.'
      : 'You are in the corridor.';
  return { text, chamber: ci, level: me.level, floors: c?.floors.length ?? 1 };
}

/** The measure tool: straight ahead to the first wall or stack, and from your mark (to the centimetre). */
export function measureOf(world: WalkWorld, me: Me, mark: Walker | null): Measure {
  const ahead = aheadOf(world, me, me.heading);
  const cm = (m: number) => Math.round(m * 100) / 100;
  return {
    ahead: ahead ? { d: cm(ahead.d), what: ahead.what } : null,
    fromMark: mark ? cm(Math.hypot(me.x - mark.x, me.y - mark.y)) : null,
    floorsApart: mark ? me.level - mark.level : 0,
  };
}

/**
 * The two lights that follow the visitor (the LED strips are glowing shapes, not light sources): one over you and one a few
 * metres ahead, hung under the ceiling of the room you stand in, or under the deck above on an upper floor. Dark outside the
 * walk; they are always there, so the number of lights never changes (no shader rebuilt).
 */
export function hangLamps(lamps: (THREE.PointLight | null)[], scene: StoreScene, origin: Origin, me: Me, on: boolean) {
  const ci = me.inside >= 0 ? me.inside : chamberAt(scene, me);
  const ch = ci >= 0 ? scene.chambers[ci] : null;
  const room = ch ? ch.h : (scene.building?.height ?? scene.height);
  const base = ch && me.inside >= 0 && me.level > 1 ? (ch.floors[me.level - 1]?.z0 ?? 0) : 0;
  const hang = Math.max(EYE + 0.6, Math.min(room - 0.35, base + 4.2));
  lamps.forEach((l, i) => {
    if (!l) return;
    if (!on) {
      l.intensity = 0;
      return;
    }
    const reach = i * 5;
    l.position.set(wx(origin, me.x + Math.cos(me.heading) * reach), hang, wz(origin, me.y + Math.sin(me.heading) * reach));
    l.intensity = i === 0 ? 46 : 34;
  });
}

/**
 * The look of each mode, as in the classic view: outside, full daylight and no haze; walking, a softer sky (the lights inside
 * carry the room), a slightly lower exposure, faint reflections (at grazing angles down a passage they washed the doors white)
 * and the haze far away.
 */
export function applyLook(gl: THREE.WebGLRenderer, world: THREE.Scene, walking: boolean) {
  const fog = walking ? HAZE : null;
  if (world.fog !== fog) world.fog = fog;
  gl.toneMappingExposure = walking ? 0.9 : 1;
  if (world.environment) world.environmentIntensity = walking ? 0.12 : 0.35;
}

/**
 * A slow device (fewer than 20 frames a second while moving, six frames running) draws fewer pixels while the visitor moves,
 * down to half, and is sharp again once still: the same as the classic view. `ratio` is that device's share, remembered.
 */
export function sharpness(gl: THREE.WebGLRenderer, full: number, pace: { slow: number; ratio: number }, moving: boolean, gap: number) {
  if (moving && gap > 0.05) {
    if (++pace.slow >= 6) {
      pace.slow = 0;
      pace.ratio = Math.max(0.5, pace.ratio * 0.8);
    }
  } else if (moving) pace.slow = 0;
  const want = moving ? full * pace.ratio : full;
  if (gl.getPixelRatio() !== want) gl.setPixelRatio(want);
}

/** Labels: on top of everything from outside; walking, hidden behind walls like real signs. */
export function labelsBehindWalls(groups: THREE.Object3D[], on: boolean) {
  for (const g of groups)
    g.traverse((o) => {
      if (o instanceof THREE.Sprite && o.material.depthTest !== on) o.material.depthTest = on;
    });
}

/** The ceilings, the hall's roof and its lights: only when walking (from outside the roof is off, to look in). */
export function showWalkOnly(shell: Shell, on: boolean) {
  shell.walkOnly.visible = on;
}

const ring = new THREE.Raycaster();
const CENTRE = new THREE.Vector2(0, 0);
/** What the ring in the middle of the view meets, nearest first: places, and the walls that stop it. */
export function underRing(cam: THREE.Camera, shell: Shell, places: PlacesState): THREE.Intersection[] {
  ring.setFromCamera(CENTRE, cam);
  ring.far = REACH;
  return ring.intersectObjects([...places.picks.map((p) => p.mesh as THREE.Object3D), ...(shell.walls as THREE.Object3D[])], false);
}
