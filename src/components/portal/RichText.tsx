'use client';

/**
 * Rich text for longer writing — an expert's answer, a listing's details: **bold**, *italic*, headings and lists.
 * What is saved is plain text with a few marks (as in a chat app), never HTML, so nothing a person types can run on
 * someone else's screen: RichText draws the marks as React elements, and plainText takes them out for reading aloud.
 * Text written before (with no marks) shows exactly as it did.
 */
import { Fragment, useRef, useState, type ReactNode } from 'react';
import { Bold, Eye, Heading2, Italic, List, ListOrdered, PenLine } from 'lucide-react';

import { INPUT } from '@/components/portal/kit';

type Block = { kind: 'h'; text: string } | { kind: 'ul' | 'ol'; items: string[] } | { kind: 'p'; lines: string[] };

const BULLET = /^\s*[-•*]\s+(.*)$/;
const NUMBER = /^\s*\d{1,3}[.)]\s+(.*)$/;
const HEADING = /^\s*#{1,3}\s+(.*)$/;

/** The text's paragraphs, headings and lists. */
export function richBlocks(text: string): Block[] {
  const out: Block[] = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const last = out[out.length - 1];
    let m: RegExpExecArray | null;
    if (!line.trim()) out.push({ kind: 'p', lines: [] });
    else if ((m = HEADING.exec(line))) out.push({ kind: 'h', text: m[1] });
    else if ((m = BULLET.exec(line))) {
      if (last?.kind === 'ul') last.items.push(m[1]);
      else out.push({ kind: 'ul', items: [m[1]] });
    } else if ((m = NUMBER.exec(line))) {
      if (last?.kind === 'ol') last.items.push(m[1]);
      else out.push({ kind: 'ol', items: [m[1]] });
    }
    else if (last?.kind === 'p') last.lines.push(line);
    else out.push({ kind: 'p', lines: [line] });
  }
  return out.filter((b) => b.kind !== 'p' || b.lines.length > 0);
}

/** **bold** and *italic* inside a line (a lone * as in "2 * 3" stays as it is). */
const INLINE = /\*\*(?=\S)([^*\n]*?\S)\*\*|\*(?=\S)([^*\n]*?\S)\*/g;

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index! > at) out.push(text.slice(at, m.index));
    out.push(m[1] !== undefined ? <strong key={m.index} className="font-semibold">{m[1]}</strong> : <em key={m.index}>{m[2]}</em>);
    at = m.index! + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** The text without its marks: for reading aloud, a short preview or a document. */
export function plainText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(HEADING, '$1').replace(BULLET, '• $1'))
    .join('\n')
    .replace(INLINE, (_, b?: string, i?: string) => b ?? i ?? '');
}

/** Whether the text uses any of the marks (so a plain message stays a plain paragraph). */
export const hasMarks = (text: string) => richBlocks(text).some((b) => b.kind !== 'p') || new RegExp(INLINE.source).test(text);

export function RichText({ text, className = '', dir }: { text: string; className?: string; dir?: 'rtl' }) {
  return (
    <div dir={dir} className={`space-y-2 break-words ${className}`}>
      {richBlocks(text).map((b, i) =>
        b.kind === 'h' ? (
          <p key={i} className="font-bold">{inline(b.text)}</p>
        ) : b.kind === 'p' ? (
          <p key={i}>
            {b.lines.map((l, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {inline(l)}
              </Fragment>
            ))}
          </p>
        ) : b.kind === 'ul' ? (
          <ul key={i} className="list-disc space-y-1 ps-5">{b.items.map((t, j) => <li key={j}>{inline(t)}</li>)}</ul>
        ) : (
          <ol key={i} className="list-decimal space-y-1 ps-5">{b.items.map((t, j) => <li key={j}>{inline(t)}</li>)}</ol>
        ),
      )}
    </div>
  );
}

type Tool = { label: string; Icon: typeof Bold; wrap?: string; prefix?: (n: number) => string };
const TOOLS: Tool[] = [
  { label: 'Bold', Icon: Bold, wrap: '**' },
  { label: 'Italic', Icon: Italic, wrap: '*' },
  { label: 'Heading', Icon: Heading2, prefix: () => '## ' },
  { label: 'Bulleted list', Icon: List, prefix: () => '- ' },
  { label: 'Numbered list', Icon: ListOrdered, prefix: (n) => `${n}. ` },
];
const ANY_PREFIX = /^(\s*#{1,3}\s+|\s*[-•*]\s+|\s*\d{1,3}[.)]\s+)/;

/** A text box with a small toolbar (bold, italic, heading, lists) and a preview. */
export function RichTextEditor({
  id,
  value,
  onChange,
  rows = 4,
  maxLength,
  placeholder,
  label,
  dir,
}: {
  id: string;
  value: string;
  onChange: (next: string) => void;
  rows?: number;
  maxLength?: number;
  placeholder?: string;
  /** Names the box for screen readers when the visible label is elsewhere. */
  label?: string;
  dir?: 'rtl';
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [preview, setPreview] = useState(false);

  const apply = (t: Tool) => {
    const el = box.current;
    if (!el) return;
    const { selectionStart: a, selectionEnd: b } = el;
    let next: string;
    let selA: number;
    let selB: number;
    if (t.wrap) {
      const w = t.wrap;
      const picked = value.slice(a, b) || 'text';
      next = value.slice(0, a) + w + picked + w + value.slice(b);
      selA = a + w.length;
      selB = selA + picked.length;
    } else {
      // Whole lines: add the mark to each, or take it off when every line already has it.
      const start = value.lastIndexOf('\n', a - 1) + 1;
      const endNl = value.indexOf('\n', b);
      const end = endNl === -1 ? value.length : endNl;
      const lines = value.slice(start, end).split('\n');
      const already = lines.every((l) => (t.label === 'Numbered list' ? NUMBER.test(l) : t.label === 'Heading' ? HEADING.test(l) : BULLET.test(l)));
      const changed = lines.map((l, i) => (already ? l.replace(ANY_PREFIX, '') : t.prefix!(i + 1) + l.replace(ANY_PREFIX, ''))).join('\n');
      next = value.slice(0, start) + changed + value.slice(end);
      selA = start;
      selB = start + changed.length;
    }
    if (maxLength && next.length > maxLength) return;
    onChange(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(selA, selB);
    });
  };

  return (
    <div className="rounded-xl ring-1 ring-inset ring-slate-300 focus-within:ring-2 focus-within:ring-forest" data-rich-editor>
      <div role="toolbar" aria-label="Text style" aria-controls={id} className="flex flex-wrap items-center gap-1 border-b border-slate-200 px-1.5 py-1">
        {TOOLS.map((t) => (
          <button
            key={t.label}
            type="button"
            title={t.label}
            aria-label={t.label}
            disabled={preview}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => apply(t)}
            className="grid h-9 w-9 cursor-pointer place-items-center rounded-lg text-slate-700 hover:bg-slate-100 disabled:cursor-default disabled:opacity-40"
          >
            <t.Icon className="h-4 w-4" aria-hidden />
          </button>
        ))}
        <button
          type="button"
          aria-pressed={preview}
          onClick={() => setPreview((p) => !p)}
          className="ms-auto inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
        >
          {preview ? <PenLine className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
          {preview ? 'Write' : 'Preview'}
        </button>
      </div>
      {preview ? (
        <div className="min-h-24 px-3.5 py-2.5 text-sm text-ink" aria-live="polite">
          {value.trim() ? <RichText text={value} dir={dir} /> : <p className="text-slate-500">Nothing written yet.</p>}
        </div>
      ) : (
        <textarea
          ref={box}
          id={id}
          rows={rows}
          dir={dir}
          maxLength={maxLength}
          value={value}
          aria-label={label}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          className={`${INPUT} rounded-t-none shadow-none ring-0 hover:ring-0 focus:ring-0`}
        />
      )}
    </div>
  );
}
