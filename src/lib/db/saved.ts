'use client';

/**
 * What a person types on a screen that has no form of its own to send — the season planner's ticks and sums, the Kissan
 * Tools cart, a dealer's stock list, a cold store owner's unfinished setup — kept on the server
 * (20261203000000_saved_on_server.sql), with a copy on this phone so it shows at once and is not lost without a connection.
 *
 *   - Signed in, the server's copy is the one that counts: opening the screen on another phone shows the same thing.
 *   - A change is sent about a second after the last tap. Until the server has it, the phone's copy is marked "not sent yet";
 *     it is sent when the connection is back (or the next time the screen opens), and is never replaced by the older copy
 *     from the server in the meantime.
 *   - A copy this phone kept for another account is never shown or sent: it is cleared first. A copy kept before this step
 *     (from before things were saved on the server) is sent once, for the account that opens it first.
 *   - While the database step has not been run, the screen keeps working from the phone's copy and says so.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { isSetupMissing, supabase, supabaseConfigured } from '@/lib/db/client';
import { usePersistentState } from '@/lib/portal-store';

/** saved: the server has it · saving: being sent · waiting: kept on this phone, sent when the connection is back ·
 *  not-set-up: the database step is not run, so it is kept on this phone only · local: not signed in (yet). */
export type SyncState = 'local' | 'saving' | 'saved' | 'waiting' | 'not-set-up';

export interface Remote<T> {
  /** The server's copy; undefined when it has none. */
  pull: (me: string) => Promise<T | undefined>;
  push: (me: string, value: T) => Promise<void>;
}

type Meta = { owner: string | null; dirty: boolean };
const metaKey = (local: string) => `kr_sync:${local}`;

function readMeta(local: string): Meta {
  try {
    const m = JSON.parse(localStorage.getItem(metaKey(local)) ?? 'null') as Partial<Meta> | null;
    return { owner: typeof m?.owner === 'string' ? m.owner : null, dirty: m?.dirty === true };
  } catch {
    return { owner: null, dirty: false };
  }
}
function writeMeta(local: string, m: Meta) {
  try {
    localStorage.setItem(metaKey(local), JSON.stringify(m));
  } catch {
    /* private mode: the server copy is still sent */
  }
}
function readLocal<T>(local: string, seed: T): T {
  try {
    const raw = localStorage.getItem(local);
    return raw === null ? seed : (JSON.parse(raw) as T);
  } catch {
    return seed;
  }
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Who is signed in on this phone (no network: read from the session kept here). */
async function signedInId(): Promise<string | null> {
  if (!supabaseConfigured) return null;
  try {
    const { data } = await supabase.auth.getSession();
    return data.session?.user.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Like usePersistentState (the same local key, so what this phone already holds shows at once), and kept on the server
 * through `remote`. `seed` and `remote` must be module-level constants.
 */
export function useSynced<T>(local: string, seed: T, remote: Remote<T>): [T, (next: T | ((prev: T) => T)) => void, SyncState] {
  const [value, setLocal] = usePersistentState<T>(local, seed);
  const [state, setState] = useState<SyncState>('local');
  const me = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const send = useCallback(async () => {
    const uid = me.current;
    if (!uid) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const v = readLocal(local, seed);
    setState('saving');
    try {
      await remote.push(uid, v);
      // A change made while this was on its way is still to be sent (its own timer is running).
      if (same(readLocal(local, seed), v)) writeMeta(local, { owner: uid, dirty: false });
      setState('saved');
    } catch (e) {
      setState(isSetupMissing(e as { message?: string; code?: string }) ? 'not-set-up' : 'waiting');
    }
  }, [local, seed, remote]);

  // Opened: whose copy this phone holds, then either send what was not sent yet or take the server's copy.
  useEffect(() => {
    let live = true;
    void (async () => {
      const uid = await signedInId();
      if (!live || !uid) return;
      me.current = uid;
      const meta = readMeta(local);
      let dirty: boolean;
      if (meta.owner && meta.owner !== uid) {
        setLocal(seed);
        dirty = false;
      } else dirty = meta.owner ? meta.dirty : !same(readLocal(local, seed), seed);
      writeMeta(local, { owner: uid, dirty });
      if (dirty) return void send();
      try {
        const v = await remote.pull(uid);
        if (!live) return;
        // Tapped while it loaded: the tap wins, and is being sent.
        if (readMeta(local).dirty) return;
        if (v !== undefined) setLocal(v);
        setState('saved');
      } catch (e) {
        if (live) setState(isSetupMissing(e as { message?: string; code?: string }) ? 'not-set-up' : 'waiting');
      }
    })();
    return () => {
      live = false;
    };
  }, [local, seed, remote, setLocal, send]);

  // Back online, or back on this tab: send what is waiting.
  useEffect(() => {
    const retry = () => {
      if (me.current && readMeta(local).dirty && document.visibilityState === 'visible') void send();
    };
    window.addEventListener('online', retry);
    document.addEventListener('visibilitychange', retry);
    return () => {
      window.removeEventListener('online', retry);
      document.removeEventListener('visibilitychange', retry);
    };
  }, [local, send]);

  // Leaving the screen with a change still waiting for its timer: send it now.
  useEffect(
    () => () => {
      if (timer.current) void send();
    },
    [send],
  );

  const set = useCallback(
    (next: T | ((prev: T) => T)) => {
      setLocal(next);
      writeMeta(local, { owner: me.current ?? readMeta(local).owner, dirty: true });
      if (!me.current) return;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void send(), 900);
      setState('saving');
    },
    [local, setLocal, send],
  );

  return [value, set, state];
}

/** A row of saved_state: one value per person and key. */
export function savedState<T>(key: string): Remote<T> {
  return {
    pull: async (me) => {
      const { data, error } = await supabase.from('saved_state').select('value').eq('user_id', me).eq('key', key).maybeSingle();
      if (error) throw error;
      return data ? (data.value as T) : undefined;
    },
    push: async (me, value) => {
      const { error } = await supabase.from('saved_state').upsert({ user_id: me, key, value, updated_at: new Date().toISOString() }, { onConflict: 'user_id,key' });
      if (error) throw error;
    },
  };
}

/** Forget a saved_state row (a finished cold store setup). Never throws. */
export async function forgetSaved(key: string): Promise<void> {
  try {
    const uid = await signedInId();
    if (uid) await supabase.from('saved_state').delete().eq('user_id', uid).eq('key', key);
  } catch {
    /* nothing to forget, or no connection: the next save replaces it */
  }
}

// ── a cold store owner's unfinished setup (OwnerWizard): cold_wizard:new, or cold_wizard:<listing id> ──
const coldKey = (listing: string | null) => `cold_wizard:${listing ?? 'new'}`;
const coldTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** Kept on the account a moment after the last change; null removes it (the store was saved or published). Never throws. */
export function keepColdDraft(listing: string | null, draft: unknown | null) {
  const key = coldKey(listing);
  const t = coldTimers.get(key);
  if (t) clearTimeout(t);
  coldTimers.set(
    key,
    setTimeout(() => {
      coldTimers.delete(key);
      void (async () => {
        const uid = await signedInId();
        if (!uid) return;
        try {
          if (draft === null) await forgetSaved(key);
          else await savedState<unknown>(key).push(uid, draft);
        } catch {
          /* kept on this phone; sent with the next change */
        }
      })();
    }, draft === null ? 0 : 1200),
  );
}

/** The setup typed on another phone, or null. Never throws. */
export async function coldDraftOnAccount(listing: string | null): Promise<unknown | null> {
  const uid = await signedInId();
  if (!uid) return null;
  try {
    return (await savedState<unknown>(coldKey(listing)).pull(uid)) ?? null;
  } catch {
    return null;
  }
}

/** In words, for the small line under a screen that saves this way; null when there is nothing to say. */
export function syncWords(state: SyncState): string | null {
  switch (state) {
    case 'saved':
      return 'Saved to your account.';
    case 'saving':
      return 'Saving to your account…';
    case 'waiting':
      return 'Kept on this phone: it is saved to your account when the connection is back.';
    case 'not-set-up':
      return 'Kept on this phone only for now: KashRoot is still setting up saving this to your account.';
    default:
      return null;
  }
}
