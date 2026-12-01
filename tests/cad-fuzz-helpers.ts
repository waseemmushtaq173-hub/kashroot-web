/**
 * Seeded random models for the fuzz tests (tests/cad-fuzz.spec.ts and
 * tests/cad-kernel-fuzz.spec.ts). Not a test file itself.
 */
import type { Feature, FeatureType } from '@/features/cad/documents/features';
import { bodyIds, bodyKind } from '@/features/cad/documents/graph';
import { createCadStore } from '@/features/cad/state/store';

/** A small seeded generator (mulberry32), so every run sees the same cases. */
export function seeded(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T,>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)] };
}

export type Rand = ReturnType<typeof seeded>;

const PRIMITIVES: FeatureType[] = ['box', 'cylinder', 'sketch', 'box', 'sketch'];
const OPERATIONS: FeatureType[] = ['extrude', 'revolve', 'boolean', 'boolean', 'shell', 'fillet', 'chamfer', 'transform', 'chamber', 'store'];

/**
 * A model made the way a person makes one: drafts committed through the
 * workspace's own checks, values pushed around (mostly a little, sometimes
 * to the limits), refused drafts tried again with something else.
 */
export function randomModel(r: Rand, steps: number): Feature[] {
  const store = createCadStore();
  for (let attempt = 0; store.getState().features.length < steps && attempt < steps * 5; attempt++) {
    const { features } = store.getState();
    const type = features.length < 2 || r.next() < 0.3 ? r.pick(PRIMITIVES) : r.pick(OPERATIONS);
    store.getState().startDraft(type, type === 'boolean' ? { op: r.pick(['union', 'cut', 'intersect'] as const) } : {});
    const draft = store.getState().draft;
    if (!draft) continue;
    if (type === 'boolean') {
      const free = new Set(bodyIds(features));
      const tools = features.filter((f) => free.has(f.id) && bodyKind(f) === 'solid' && f.id !== draft.params.target).map((f) => f.id);
      if (tools.length) store.getState().setDraftParam('tools', [r.pick(tools)]);
    }
    for (const [key, value] of Object.entries(draft.params)) {
      if (typeof value !== 'number' || r.next() < 0.6) continue;
      const roll = r.next();
      const next = roll < 0.85 ? value * (0.5 + r.next() * 1.5) + (value === 0 ? r.int(2000) - 1000 : 0) : roll < 0.9 ? 0.1 : roll < 0.95 ? 0 : value * 50;
      store.getState().setDraftParam(key, Math.round(next * 1000) / 1000);
    }
    if (!store.getState().commitDraft().ok) store.getState().cancelDraft();
  }
  return store.getState().features;
}

