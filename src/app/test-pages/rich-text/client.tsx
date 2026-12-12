'use client';

import { useState } from 'react';

import { plainText, RichText, RichTextEditor } from '@/components/portal/RichText';

const SAVED = '## Apple scab\nSpray **before rain**, then *again* after 10 days.\n- Remove fallen leaves\n- Prune for air\n1. Check the label\n2. Ask an agronomist\n<img src=x onerror=alert(1)> 2 * 3 * 4';

export function RichTextTestPage() {
  const [text, setText] = useState('');
  return (
    <main className="mx-auto max-w-2xl space-y-6 p-4">
      <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-950">Test page — nothing here is saved.</p>
      <section aria-label="Editor">
        <label htmlFor="rt" className="text-sm font-medium">Answer</label>
        <RichTextEditor id="rt" value={text} onChange={setText} />
        <pre data-testid="raw" className="mt-2 whitespace-pre-wrap text-xs">{text}</pre>
      </section>
      <section aria-label="Saved answer">
        <RichText text={SAVED} />
      </section>
      <pre data-testid="plain" className="whitespace-pre-wrap text-xs">{plainText(SAVED)}</pre>
    </main>
  );
}
