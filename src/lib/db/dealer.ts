'use client';

/**
 * An agro-dealer's stock list and licence files, kept on the server (20261203000000_saved_on_server.sql):
 *   - dealer_stock: the batch-coded stock on Dealer → Inventory, saved as the whole list (kr_dealer_stock_save) through
 *     lib/db/saved, with a copy on the phone.
 *   - dealer_licences: the licence files a dealer sends on Dealer → Compliance. A file is "verified" only after a KashRoot
 *     admin looked at it (kr_dealer_licence_check), never because a file was chosen.
 */
import { dbMessage, supabase } from '@/lib/db/client';
import { dataUrlToBlob, readFileAsDataUrl } from '@/lib/db/lab';
import { isRtfFile } from '@/lib/rtf';
import type { Remote } from '@/lib/db/saved';

export type StockType = 'fertilizer' | 'pesticide' | 'seed' | 'other';

export interface StockRow {
  id: string;
  name: string;
  batch: string;
  expiry: string;
  stock: number;
  manufacturer?: string;
  type?: StockType;
  registration?: string;
  registered: boolean;
}

type StockDb = { id: string; name: string; batch: string; expiry: string | null; stock: number; manufacturer: string | null; type: StockType; registration: string | null; registered: boolean };

export const DEALER_STOCK: Remote<StockRow[]> = {
  pull: async (me) => {
    const { data, error } = await supabase
      .from('dealer_stock')
      .select('id, name, batch, expiry, stock, manufacturer, type, registration, registered')
      .eq('dealer_id', me)
      .order('position');
    if (error) throw error;
    return ((data ?? []) as StockDb[]).map((r) => ({
      id: r.id,
      name: r.name,
      batch: r.batch,
      expiry: r.expiry ?? '',
      stock: Number(r.stock),
      manufacturer: r.manufacturer ?? undefined,
      type: r.type,
      registration: r.registration ?? undefined,
      registered: r.registered,
    }));
  },
  push: async (_me, rows) => {
    const { error } = await supabase.rpc('kr_dealer_stock_save', { p_rows: rows });
    if (error) throw error;
  },
};

// ── licence files ──

export type LicenceKind = 'insecticide' | 'fertiliser' | 'seed' | 'gst';
export const LICENCE_KINDS: { kind: LicenceKind; name: string }[] = [
  { kind: 'insecticide', name: 'Insecticide selling licence' },
  { kind: 'fertiliser', name: 'Fertiliser dealer registration' },
  { kind: 'seed', name: 'Seed dealer licence' },
  { kind: 'gst', name: 'GST registration certificate' },
];
export const licenceName = (kind: string) => LICENCE_KINDS.find((k) => k.kind === kind)?.name ?? kind;

export interface LicenceFile {
  kind: LicenceKind;
  file_name: string;
  /** sent: waiting for KashRoot · verified / rejected: a KashRoot admin looked at the file */
  state: 'sent' | 'verified' | 'rejected';
  note: string | null;
  sent_at: string;
  checked_at: string | null;
}
const LICENCE_COLUMNS = 'kind, file_name, state, note, sent_at, checked_at';

/** About 2 MB: the file is kept as text, a third bigger, under the database's 3,000,000-character limit. */
const MAX_BYTES = 2_200_000;
const TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
const isDoc = (file: File) => TYPES.includes(file.type) || isRtfFile(file);

/** This dealer's licence files (without the files themselves). */
export async function myLicences(me: string): Promise<LicenceFile[]> {
  const { data, error } = await supabase.from('dealer_licences').select(LICENCE_COLUMNS).eq('dealer_id', me);
  if (error) throw new Error(dbMessage(error, 'Could not load your licence files.'));
  return (data ?? []) as LicenceFile[];
}

/** Send (or replace) a licence file: it waits for KashRoot to check it. */
export async function sendLicence(kind: LicenceKind, file: File): Promise<void> {
  if (!isDoc(file)) throw new Error('Send the licence as a PDF, a photo (JPG, PNG or WebP) or a Word document saved as Rich Text (.rtf).');
  if (file.size > MAX_BYTES) throw new Error('The file is too big: at most 2 MB. Take a photo of the licence instead, or make the PDF smaller.');
  const data = await readFileAsDataUrl(file);
  const { error } = await supabase.rpc('kr_dealer_licence_send', { p_kind: kind, p_file_name: file.name.slice(0, 100), p_file_data: data });
  if (error) throw new Error(dbMessage(error, 'Could not send the licence file.'));
}

export async function removeLicence(kind: LicenceKind): Promise<void> {
  const { error } = await supabase.rpc('kr_dealer_licence_remove', { p_kind: kind });
  if (error) throw new Error(dbMessage(error, 'Could not remove the licence file.'));
}

// ── KashRoot admin: licence files waiting to be checked ──

export interface LicenceToCheck extends LicenceFile {
  dealer_id: string;
  dealer: string;
  email: string;
}

/** Files waiting for a check first, then the latest checked ones. */
export async function licencesToCheck(): Promise<LicenceToCheck[]> {
  const { data, error } = await supabase
    .from('dealer_licences')
    .select(`dealer_id, ${LICENCE_COLUMNS}`)
    .order('sent_at', { ascending: false })
    .limit(200);
  if (error) throw error;
  const rows = (data ?? []) as (LicenceFile & { dealer_id: string })[];
  const ids = [...new Set(rows.map((r) => r.dealer_id))];
  const people = new Map<string, { full_name: string | null; email: string | null }>();
  if (ids.length) {
    const { data: ps } = await supabase.from('profiles').select('id, full_name, email').in('id', ids);
    for (const p of (ps ?? []) as { id: string; full_name: string | null; email: string | null }[]) people.set(p.id, p);
  }
  const order = { sent: 0, rejected: 1, verified: 2 } as const;
  return rows
    .map((r) => ({ ...r, dealer: people.get(r.dealer_id)?.full_name || 'A dealer', email: people.get(r.dealer_id)?.email ?? '' }))
    .sort((a, b) => order[a.state] - order[b.state] || b.sent_at.localeCompare(a.sent_at));
}

/** The file itself, to open (a PDF or photo) or save (an .rtf document). */
export async function licenceBlob(dealer: string, kind: LicenceKind): Promise<Blob> {
  const { data, error } = await supabase.from('dealer_licences').select('file_data').eq('dealer_id', dealer).eq('kind', kind).maybeSingle();
  if (error || !data) throw new Error(dbMessage(error, 'That licence file is no longer there.'));
  return dataUrlToBlob((data as { file_data: string }).file_data);
}

export async function checkLicence(dealer: string, kind: LicenceKind, state: 'verified' | 'rejected', note?: string): Promise<void> {
  const { error } = await supabase.rpc('kr_dealer_licence_check', { p_dealer: dealer, p_kind: kind, p_state: state, p_note: note ?? null });
  if (error) throw new Error(dbMessage(error, 'Could not save the check.'));
}
