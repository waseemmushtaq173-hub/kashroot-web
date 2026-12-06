'use client';

/** One small line saying whether what was typed on this screen is saved to the account (lib/db/saved). */
import { CloudCheck, CloudOff, Loader2 } from 'lucide-react';

import { syncWords, type SyncState } from '@/lib/db/saved';

export function SyncNote({ state, className = '' }: { state: SyncState; className?: string }) {
  const words = syncWords(state);
  if (!words) return null;
  const Icon = state === 'saved' ? CloudCheck : state === 'saving' ? Loader2 : CloudOff;
  const tone = state === 'saved' ? 'text-emerald-800' : state === 'saving' ? 'text-slate-600' : 'text-amber-900';
  return (
    <p role="status" data-sync={state} className={`flex items-start gap-1.5 text-xs ${tone} ${className}`}>
      <Icon className={`mt-px h-3.5 w-3.5 shrink-0 ${state === 'saving' ? 'animate-spin' : ''}`} aria-hidden />
      <span>{words}</span>
    </p>
  );
}
