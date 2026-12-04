'use client';

/**
 * Which 3D engine draws the cold store: 'classic' (ColdStore3D, plain three.js) or 'r3f' (ColdStoreFiber, React Three
 * Fiber — the migration in progress, see the 3D roadmap). Classic unless asked: `?engine=r3f` in the address turns the new
 * one on and remembers it on this device; `?engine=classic` turns it off again. Nothing else changes until the new view
 * does everything the classic one does.
 */
import { useSyncExternalStore } from 'react';

export type StoreEngine = 'classic' | 'r3f';

const KEY = 'kr_3d_engine';

function read(): StoreEngine {
  try {
    const asked = new URLSearchParams(window.location.search).get('engine');
    if (asked === 'r3f' || asked === 'classic') {
      localStorage.setItem(KEY, asked);
      return asked;
    }
    return localStorage.getItem(KEY) === 'r3f' ? 'r3f' : 'classic';
  } catch {
    return 'classic';
  }
}

const never = () => () => undefined;

/** The engine for this device: classic on the server and while the page hydrates, then what the address or the device says. */
export function useStoreEngine(): StoreEngine {
  return useSyncExternalStore(never, read, () => 'classic');
}
