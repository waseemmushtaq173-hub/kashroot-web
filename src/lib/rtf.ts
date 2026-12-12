/**
 * Rich Text Format (.rtf) in KashRoot, the format Word, WordPad and LibreOffice open:
 *   - Uploads: a lab's soil report and a dealer's licence can be an .rtf file as well as a PDF or a photo. A file is
 *     accepted only when it really is RTF and carries nothing a word processor fetches or runs on its own: no field at all
 *     (DDE, INCLUDEPICTURE, LINK…), embedded object, remote template, data store, mail merge, shape or picture property. The
 *     database checks the same (20261212000000_rich_text_files.sql).
 *   - Downloads: the cold store receipt and the soil-test report can be saved as an .rtf document (rtfDocument, saveRtf).
 */

export const RTF_MIME = 'application/rtf';
/** What a file input accepts for documents: PDF, photos and RTF. */
export const DOC_ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp,.rtf,application/rtf,text/rtf';

/** An .rtf file, whatever type the phone or browser gave it (often none, or text/rtf). */
export function isRtfFile(file: { name?: string; type: string }): boolean {
  return file.type === 'application/rtf' || file.type === 'text/rtf' || /\.rtf$/i.test(file.name ?? '');
}

/** The file extension for each kind of document KashRoot keeps, by its data: address type. */
const EXT: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', [RTF_MIME]: 'rtf' };

/**
 * A safe name to save a kept file under: the uploader's name without its extension or any path, ending in the extension
 * of what the file really is. So a lab cannot hand a farmer "report.hta" or "report.bat" (an .rtf may hold any text).
 * The database stores names the same way (kr_doc_file_name); this also covers names kept before it did.
 */
export function safeFileName(name: string | null | undefined, dataUrl: string, fallback = 'document'): string {
  const type = /^data:([^;,]+)/.exec(dataUrl)?.[1]?.toLowerCase() ?? '';
  const ext = EXT[type] ?? 'bin';
  const base = (name ?? '')
    .replace(/^.*[\\/]/, '')
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '')
    .replace(/\.[^.]*$/, '')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, 90);
  return `${base || fallback}.${ext}`;
}

/**
 * Control words that make a word processor fetch or run something. Every field is refused rather than particular field
 * words (DDEAUTO, INCLUDEPICTURE…), which could be written in another case, split across groups or escaped. So is every
 * shape or picture property (\\shp…, \\sp, \\sn, \\sv, \\picprop): one such as pibName can link a picture from elsewhere.
 */
const UNSAFE = [/\\(field|fldinst|fldrslt|obj[a-z]*|template|datastore|mailmerge|fontemb|fontfile|shp[a-z]*|sp|sn|sv|picprop)(?![a-z])/];

/** Why this text cannot be uploaded as RTF, in words; null when it can. Matches the database's kr_doc_file_ok. */
export function rtfProblem(text: string): string | null {
  // In any case, without the line breaks an RTF reader skips.
  const t = text.replace(/[\r\n]/g, '').toLowerCase();
  if (text.includes('\0') || !t.replace(/^[ \t]+/, '').startsWith('{\\rtf')) return 'This is not a real .rtf file. Save it again as "Rich Text Format (.rtf)", or send a PDF.';
  if (UNSAFE.some((re) => re.test(t))) return 'This .rtf file has a field, a link or an embedded object in it (page numbers, pasted links and pictures count), which KashRoot does not accept for safety. Save it as a PDF instead.';
  return null;
}

/** An .rtf file as a data: address of type application/rtf, after the safety check; throws the reason when refused. */
export async function readRtfAsDataUrl(file: File): Promise<string> {
  const text = await file.text();
  const problem = rtfProblem(text);
  if (problem) throw new Error(problem);
  const bytes = new Uint8Array(await file.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${RTF_MIME};base64,${btoa(bin)}`;
}

// ── writing a document ──

/** Text as RTF: the three special characters escaped, anything beyond plain ASCII as a Unicode escape, line breaks kept. */
export function rtfText(s: string): string {
  let out = '';
  for (const ch of s.replace(/\r\n?/g, '\n')) {
    const c = ch.codePointAt(0)!;
    if (ch === '\\' || ch === '{' || ch === '}') out += `\\${ch}`;
    else if (ch === '\n') out += '\\line ';
    else if (ch === '\t') out += '\\tab ';
    else if (c < 0x20) continue;
    else if (c < 0x80) out += ch;
    else if (c <= 0xffff) out += `\\u${c > 0x7fff ? c - 0x10000 : c}?`;
    else {
      // Outside the basic plane (emoji): RTF takes it as a UTF-16 pair.
      const hi = 0xd800 + ((c - 0x10000) >> 10);
      const lo = 0xdc00 + ((c - 0x10000) & 0x3ff);
      out += `\\u${hi - 0x10000}?\\u${lo - 0x10000}?`;
    }
  }
  return out;
}

export type RtfBlock =
  | { kind: 'title'; text: string }
  | { kind: 'heading'; text: string }
  | { kind: 'para'; text: string; bold?: boolean; small?: boolean }
  | { kind: 'pairs'; rows: [string, string][] }
  | { kind: 'table'; head: string[]; rows: string[][] }
  | { kind: 'list'; items: string[] };

/** Twips (1/1440 inch) across an A4 page's text: 21 cm less 2 × 2 cm margins. */
const TEXT_WIDTH = 9638;

function row(cells: string[], bold: boolean): string {
  const w = Math.floor(TEXT_WIDTH / cells.length);
  const defs = cells.map((_, i) => `\\clbrdrb\\brdrs\\brdrw10\\brdrcf2\\cellx${w * (i + 1)}`).join('');
  const body = cells.map((c) => `\\pard\\intbl ${bold ? '\\b ' : ''}${rtfText(c)}${bold ? '\\b0' : ''}\\cell`).join('');
  return `\\trowd\\trgaph108${defs}${body}\\row`;
}

/** A whole .rtf document (A4, 2 cm margins, Calibri) from simple blocks. */
export function rtfDocument(blocks: RtfBlock[]): string {
  const parts = blocks.map((b) => {
    switch (b.kind) {
      case 'title':
        return `\\pard\\sa120\\b\\fs36\\cf1 ${rtfText(b.text)}\\cf0\\b0\\fs22\\par`;
      case 'heading':
        return `\\pard\\sb240\\sa80\\b\\fs26 ${rtfText(b.text)}\\b0\\fs22\\par`;
      case 'para':
        return `\\pard\\sa100${b.small ? '\\fs18\\cf2' : ''}${b.bold ? '\\b' : ''} ${rtfText(b.text)}${b.bold ? '\\b0' : ''}${b.small ? '\\fs22\\cf0' : ''}\\par`;
      case 'pairs':
        return b.rows.map(([k, v]) => `\\pard\\sa60\\tx2600 \\b ${rtfText(k)}\\b0\\tab ${rtfText(v)}\\par`).join('\n');
      case 'table':
        return [row(b.head, true), ...b.rows.map((r) => row(r, false)), '\\pard\\sa100\\par'].join('\n');
      case 'list':
        return b.items.map((t) => `\\pard\\fi-280\\li560\\sa60 \\bullet\\tab ${rtfText(t)}\\par`).join('\n');
    }
  });
  return [
    '{\\rtf1\\ansi\\ansicpg1252\\deff0\\uc1',
    '{\\fonttbl{\\f0\\fswiss\\fcharset0 Calibri;}}',
    '{\\colortbl;\\red22\\green101\\blue52;\\red90\\green98\\blue110;}',
    '\\paperw11906\\paperh16838\\margl1134\\margr1134\\margt1134\\margb1134',
    '\\f0\\fs22',
    ...parts,
    '}',
  ].join('\n');
}

/** Save a document on the phone or computer as name.rtf. */
export function saveRtf(name: string, doc: string) {
  const url = URL.createObjectURL(new Blob([doc], { type: RTF_MIME }));
  const a = document.createElement('a');
  a.href = url;
  a.download = /\.rtf$/i.test(name) ? name : `${name}.rtf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
