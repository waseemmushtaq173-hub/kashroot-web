'use client';

/**
 * Agro-dealer portal — batch-coded inventory, licence compliance, batch
 * manifest upload to the authenticity registry, payouts, and selling on the
 * shared Price Comparison: what a dealer lists in the Sell products tab
 * (or from a batch with "Sell on Price Comparison") goes to market_listings,
 * the same list farmers and buyers compare and order from. The public tools
 * (fertiliser check, mandi rates, Price Comparison itself) are on the home
 * page, not in here.
 *
 * The stock list is saved to the account (dealer_stock, with a copy on this
 * phone — lib/db/saved) and licence files are sent to KashRoot
 * (dealer_licences: "verified" only once a KashRoot admin checked the file —
 * lib/db/dealer); registering
 * a batch writes it to the shared registry farmers check (fertilizer_batches),
 * with the dealer's name and district. Dealers can ask KashRoot to verify
 * them (Compliance tab); payout details live in payout_accounts. The manifest
 * is read locally (CSV: name,batch,expiry,stock[,manufacturer,type,registration]).
 */
import { DOC_ACCEPT } from '@/lib/rtf';
import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  FileUp,
  FlaskConical,
  Minus,
  Plus,
  PlusCircle,
  ShieldCheck,
  Store,
  Trash2,
} from 'lucide-react';
import { toast } from '@/lib/client/toast';

import { PortalShell } from '@/components/layout/PortalShell';
import { SellerDesk } from '@/components/market/SellerDesk';
import { InputCompliancePanel } from '@/components/dealer/InputCompliancePanel';
import { PayoutForm } from '@/components/payments/PayoutForm';
import { Badge, Btn, EmptyState, Field, INPUT, Modal, PORTAL_THEMES, Panel, Tile, Skeleton } from '@/components/portal/kit';
import { myRoleRequest, requestStaffRole } from '@/lib/db/advisory';
import type { ListingInput } from '@/lib/db/market';
import { dbMessage, loadAccount, type Account } from '@/lib/db/client';
import { myPayout, type PayoutAccount } from '@/lib/db/rentals';
import { SyncNote } from '@/components/portal/SyncNote';
import { DEALER_STOCK, LICENCE_KINDS, myLicences, removeLicence, sendLicence, type LicenceFile, type LicenceKind, type StockRow, type StockType } from '@/lib/db/dealer';
import { useSynced } from '@/lib/db/saved';
import { localId } from '@/lib/portal-store';
import { supabase, supabaseConfigured } from '@/lib/supabase';

const theme = PORTAL_THEMES.dealer;

/** A batch: manufacturer is optional ("Not specified" in the registry); registration is the CIB&RC (pesticides) or FCO / licence number. */
type Batch = StockRow;

type ProductType = StockType;
const TYPES: { id: ProductType; label: string }[] = [
  { id: 'fertilizer', label: 'Fertiliser' },
  { id: 'pesticide', label: 'Pesticide / fungicide' },
  { id: 'seed', label: 'Seed / sapling' },
  { id: 'other', label: 'Other' },
];

const NO_BATCHES: Batch[] = [];

const daysUntil = (date: string) => Math.ceil((Date.parse(date) - Date.now()) / 86_400_000);

/** A batch as a Price Comparison product: the dealer adds the price. */
const SUBCATEGORY: Record<ProductType, string> = { fertilizer: 'Fertiliser', pesticide: 'Pesticide / fungicide', seed: 'Seeds & saplings', other: 'Other' };
const listingFrom = (b: Batch): Partial<ListingInput> => ({
  category: 'supplies',
  subcategory: SUBCATEGORY[b.type ?? 'other'],
  product: b.name.slice(0, 80),
  variety: (b.manufacturer ?? '').slice(0, 60),
  unit: b.type === 'fertilizer' ? 'bag' : 'piece',
  quantity: b.stock,
  details: `Batch ${b.batch} · expires ${b.expiry}${b.registration ? ` · registration ${b.registration}` : ''}${b.registered ? ' · in the KashRoot batch registry' : ''}`,
});

const EMPTY_BATCH = { name: '', batch: '', expiry: '', stock: '', manufacturer: '', type: 'fertilizer' as ProductType, registration: '' };

export default function DealerDashboardPage() {
  const [tab, setTab] = useState('inventory');
  const [batches, setBatches, stockSaved] = useSynced<Batch[]>('kr_dealer_batches_v2', NO_BATCHES, DEALER_STOCK);
  // Licence files sent to KashRoot (null while loading).
  const [licences, setLicences] = useState<LicenceFile[] | null>(null);
  const [licenceError, setLicenceError] = useState<string | null>(null);
  const [sending, setSending] = useState<LicenceKind | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [payout, setPayout] = useState<PayoutAccount | null | undefined>(undefined);
  useEffect(() => {
    void loadAccount().then((a) => {
      setAccount(a);
      if (a) void myPayout(a.id).then(setPayout).catch(() => setPayout(null));
      if (a) void myLicences(a.id).then(setLicences).catch((e: Error) => setLicenceError(e.message));
    });
    // The old checklist kept only file names on this phone (no file was ever sent): it is not shown again.
    try {
      localStorage.removeItem('kr_dealer_licences_v2');
    } catch {
      /* private mode */
    }
  }, []);
  const [addOpen, setAddOpen] = useState(false);
  // "Sell on Price Comparison" from a batch: opens the product form in the Sell products tab, filled in.
  const [sell, setSell] = useState<{ n: number; draft?: Partial<ListingInput> }>({ n: 0 });
  const sellOnPriceComparison = (draft?: Partial<ListingInput>) => {
    setSell((s) => ({ n: s.n + 1, draft }));
    setTab('market');
  };
  const [draft, setDraft] = useState(EMPTY_BATCH);
  const manifestInput = useRef<HTMLInputElement>(null);
  const licenceInput = useRef<HTMLInputElement>(null);
  const [licenceTarget, setLicenceTarget] = useState<LicenceKind | null>(null);

  const unregistered = batches.filter((b) => !b.registered);
  const expiring = batches.filter((b) => daysUntil(b.expiry) <= 60);
  const fileOf = (kind: LicenceKind) => licences?.find((l) => l.kind === kind);
  const compliant = (licences ?? []).filter((l) => l.state === 'verified').length;

  const addBatch = () => {
    const stock = Number(draft.stock);
    if (!draft.name.trim() || !draft.batch.trim() || !draft.expiry || !(stock >= 0)) return toast.error('Fill product, batch code, expiry and stock.');
    setBatches((all) => [{ id: localId('B'), name: draft.name.trim(), batch: draft.batch.trim().toUpperCase(), expiry: draft.expiry, stock, manufacturer: draft.manufacturer.trim() || undefined, type: draft.type, registration: draft.registration.trim() || undefined, registered: false }, ...all]);
    setDraft(EMPTY_BATCH);
    setAddOpen(false);
    toast.success('Batch added — register it so farmers can verify it');
  };

  /** Writes batches to the shared registry farmers verify against, with this dealer's name. */
  const pushToRegistry = async (list: Batch[]): Promise<boolean> => {
    if (!supabaseConfigured) {
      toast.error('The batch registry is not connected on this site yet.');
      return false;
    }
    if (!account) {
      toast.error('Please sign in again to register batches.');
      return false;
    }
    const { error } = await supabase.from('fertilizer_batches').upsert(
      list.map((b) => ({
        batch_code: b.batch,
        product: b.name,
        manufacturer: b.manufacturer || 'Not specified',
        expiry_date: b.expiry || null,
        product_type: b.type ?? 'fertilizer',
        registration_no: b.registration ?? null,
        dealer_name: account.business || account.name,
        dealer_licence: account.licence || null,
        dealer_district: account.district || null,
      })),
      { onConflict: 'batch_code' },
    );
    if (error) {
      const taken = /row-level security/i.test(error.message);
      toast.error(taken ? 'One of these batch codes is already registered by another dealer. Check the code on the pack.' : dbMessage(error, 'Could not register the batches.'));
      return false;
    }
    const codes = new Set(list.map((b) => b.batch));
    setBatches((all) => all.map((b) => (codes.has(b.batch) ? { ...b, registered: true } : b)));
    return true;
  };

  const registerAll = async () => {
    if (unregistered.length === 0) return toast.info('Every batch is already registered.');
    if (await pushToRegistry(unregistered)) toast.success(`${unregistered.length} batch code(s) registered — farmers can now verify them`);
  };

  const readManifest = async (file: File) => {
    const rows = (await file.text())
      .split(/\r?\n/)
      .map((line) => line.split(',').map((c) => c.trim()))
      .filter((c) => c.length >= 4 && c[0] && !/^name$/i.test(c[0]));
    const parsed: Batch[] = rows
      .filter(([, batch, expiry, stock]) => batch && !Number.isNaN(Date.parse(expiry)) && Number(stock) >= 0)
      .map(([name, batch, expiry, stock, manufacturer, type, registration]) => ({
        id: localId('B'),
        name,
        batch: batch.toUpperCase(),
        expiry,
        stock: Number(stock),
        manufacturer: manufacturer || undefined,
        type: TYPES.some((t) => t.id === type?.toLowerCase()) ? (type.toLowerCase() as ProductType) : 'fertilizer',
        registration: registration || undefined,
        registered: false,
      }));
    if (parsed.length === 0) return toast.error('No valid rows. Use CSV columns: name,batch,expiry (YYYY-MM-DD),stock');
    setBatches((all) => [...parsed, ...all.filter((b) => !parsed.some((p) => p.batch === b.batch))]);
    toast.success(`${parsed.length} batch(es) imported from ${file.name}`);
    if (await pushToRegistry(parsed)) toast.success('Imported batches registered');
  };

  /** Sends the file to KashRoot; it shows "checked" only after a KashRoot admin looked at it. */
  const attachLicence = async (file: File) => {
    const kind = licenceTarget;
    setLicenceTarget(null);
    if (!kind || !account) return;
    setSending(kind);
    try {
      await sendLicence(kind, file);
      setLicences(await myLicences(account.id));
      setLicenceError(null);
      toast.success(`${file.name} sent to KashRoot. It shows as checked once KashRoot has looked at it.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not send the licence file.');
    } finally {
      setSending(null);
    }
  };
  const dropLicence = async (kind: LicenceKind) => {
    if (!account) return;
    setSending(kind);
    try {
      await removeLicence(kind);
      setLicences(await myLicences(account.id));
      toast.success('Licence file removed');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not remove the licence file.');
    } finally {
      setSending(null);
    }
  };

  return (
    <PortalShell
      title="Agro-dealer portal"
      description="Keep every agrochemical batch traceable, licences current, and payouts flowing."
      eyebrow="Dealer"
      theme="dealer"
      kpis={[
        { label: 'Batches in stock', value: String(batches.length), trend: `${batches.reduce((s, b) => s + b.stock, 0)} units` },
        { label: 'Unregistered', value: String(unregistered.length), trend: unregistered.length ? 'Farmers cannot verify these' : 'All verifiable' },
        { label: 'Compliance', value: `${compliant}/${LICENCE_KINDS.length}`, trend: 'Licences checked by KashRoot' },
        { label: 'Expiring ≤ 60 days', value: String(expiring.length), trend: 'Sell or return first' },
      ]}
      tabs={[
        { id: 'inventory', label: 'Inventory', icon: FlaskConical, count: batches.length },
        { id: 'market', label: 'Sell products', icon: Store },
        { id: 'compliance', label: 'Compliance', icon: ClipboardCheck },
        { id: 'payouts', label: 'Payouts', icon: Banknote },
      ]}
      activeTab={tab}
      onTabChange={setTab}
      actions={
        <>
          <Btn theme={theme} variant="white" icon={FileUp} onClick={() => manifestInput.current?.click()}>Upload batch manifest</Btn>
          <Btn theme={theme} variant="white" icon={PlusCircle} onClick={() => setAddOpen(true)}>Add batch</Btn>
        </>
      }
    >
      <input
        ref={manifestInput}
        type="file"
        accept=".csv,text/csv,text/plain"
        className="hidden"
        aria-label="Batch manifest CSV"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void readManifest(file);
          e.target.value = '';
        }}
      />
      <input
        ref={licenceInput}
        type="file"
        accept={DOC_ACCEPT}
        className="hidden"
        aria-label="Licence document"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void attachLicence(file);
          e.target.value = '';
        }}
      />

      <div className="mb-6 grid gap-4 sm:grid-cols-2">
        <Tile theme={theme} icon={Store} label="Sell products" hint="In Kissan Tools and on Price Comparison" onClick={() => setTab('market')} />
        <Tile theme={theme} icon={ClipboardCheck} label="Compliance checklist" hint={`${compliant} of ${LICENCE_KINDS.length} checked by KashRoot`} onClick={() => setTab('compliance')} />
      </div>

      {tab === 'inventory' && (
        <div className="space-y-6">
          <SyncNote state={stockSaved} />
          {/* The 2D stock & label compliance board (FCO / CIB&RC), live from the batch list. */}
          <InputCompliancePanel batches={batches} />
          {unregistered.length > 0 && (
            <div className="flex flex-col gap-3 rounded-2xl bg-amber-50 p-4 ring-1 ring-amber-200 sm:flex-row sm:items-center sm:justify-between">
              <p className="flex items-start gap-2 text-sm text-amber-900">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                {unregistered.length} batch code(s) are not in the authenticity registry yet, so farmers scanning them see “unverified”.
              </p>
              <Btn theme={theme} size="sm" icon={ShieldCheck} onClick={registerAll}>Register all</Btn>
            </div>
          )}
          <Panel theme={theme} title="Batch-coded inventory" icon={FlaskConical} action={<Btn theme={theme} size="sm" icon={PlusCircle} onClick={() => setAddOpen(true)}>Add batch</Btn>}>
            {batches.length === 0 ? (
              <EmptyState theme={theme} icon={FlaskConical} title="No batches" text="Add a batch or upload a manifest CSV." />
            ) : (
              <div className="relative overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-sm">
                  <thead className="bg-ivory text-xs font-semibold uppercase tracking-wider text-slate-600">
                    <tr><th className="py-2">Product</th><th>Batch</th><th>Expiry</th><th>Stock</th><th>Registry</th><th className="sr-only">Actions</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-900/5">
                    {batches.map((b) => {
                      const days = daysUntil(b.expiry);
                      return (
                        <tr key={b.id}>
                          <td className="py-3 font-semibold text-slate-900">{b.name}</td>
                          <td className="font-mono text-xs text-slate-700">{b.batch}</td>
                          <td>
                            <span className={days <= 60 ? 'font-semibold text-red-700' : 'text-slate-700'}>{b.expiry}</span>
                            {days <= 60 && <span className="block text-xs text-red-600">{days < 0 ? 'Expired' : `${days} days left`}</span>}
                          </td>
                          <td>
                            <div className="flex items-center gap-1">
                              <button type="button" aria-label={`Reduce ${b.name} stock`} className="rounded-lg p-1 text-slate-600 hover:bg-rose-50" onClick={() => setBatches((all) => all.map((x) => (x.id === b.id ? { ...x, stock: Math.max(0, x.stock - 1) } : x)))}>
                                <Minus className="h-4 w-4" />
                              </button>
                              <span className="w-10 text-center tabular-nums">{b.stock}</span>
                              <button type="button" aria-label={`Increase ${b.name} stock`} className="rounded-lg p-1 text-slate-600 hover:bg-rose-50" onClick={() => setBatches((all) => all.map((x) => (x.id === b.id ? { ...x, stock: x.stock + 1 } : x)))}>
                                <Plus className="h-4 w-4" />
                              </button>
                            </div>
                          </td>
                          <td>
                            {b.registered ? (
                              <Badge tone="green">Registered</Badge>
                            ) : (
                              <Btn theme={theme} size="sm" variant="soft" onClick={async () => { if (await pushToRegistry([b])) toast.success(`${b.batch} registered`); }}>
                                Register
                              </Btn>
                            )}
                          </td>
                          <td className="space-x-2 whitespace-nowrap text-right">
                            <Btn theme={theme} size="sm" variant="soft" icon={Store} aria-label={`Sell ${b.name} on Price Comparison`} onClick={() => sellOnPriceComparison(listingFrom(b))}>
                              Sell
                            </Btn>
                            <Btn theme={theme} size="sm" variant="danger" icon={Trash2} aria-label={`Remove ${b.name}`} onClick={() => { setBatches((all) => all.filter((x) => x.id !== b.id)); toast.success('Batch removed'); }}>
                              Remove
                            </Btn>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className="mt-4 text-xs text-slate-500">CSV columns: <code className="break-all">name,batch,expiry,stock,manufacturer,type,registration</code> (expiry YYYY-MM-DD; type: fertilizer, pesticide, seed or other).</p>
          </Panel>
        </div>
      )}

      {tab === 'market' && (
        <div className="space-y-4">
          <p className="rounded-2xl bg-white/80 p-4 text-sm text-slate-700 ring-1 ring-slate-900/5">
            Your listings show in the <strong>Kissan Tools</strong> shop and on <strong>Price Comparison</strong>. Orders from both come here.
          </p>
          {account ? (
            <SellerDesk account={account} theme={theme} show="sell" category="supplies" addRequest={sell.n} addDraft={sell.draft} />
          ) : (
            <Skeleton label="Loading your account…" rows={2} />
          )}
        </div>
      )}

      {tab === 'compliance' && account && <DealerVerification account={account} />}

      {tab === 'compliance' && (
        <Panel theme={theme} title="Licences & registrations" icon={ClipboardCheck}>
          <p className="text-sm text-slate-600">Send a PDF, a photo or an .rtf document of each (up to 2 MB). KashRoot checks it, then it shows as checked here.</p>
          {licenceError && <p role="alert" className="mt-2 text-sm text-rose-800">{licenceError}</p>}
          {licences === null && !licenceError ? (
            <Skeleton label="Loading your licence files…" rows={2} />
          ) : (
            <ul className="mt-2 divide-y divide-slate-900/5">
              {LICENCE_KINDS.map(({ kind, name }) => {
                const f = fileOf(kind);
                const busy = sending === kind;
                return (
                  <li key={kind} data-licence={kind} data-state={f?.state ?? 'none'} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex min-w-0 items-start gap-3">
                      {f?.state === 'verified' ? (
                        <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-forest" aria-hidden />
                      ) : f?.state === 'sent' ? (
                        <Clock className="mt-0.5 h-5 w-5 shrink-0 text-slate-500" aria-hidden />
                      ) : (
                        <AlertTriangle className={`mt-0.5 h-5 w-5 shrink-0 ${f?.state === 'rejected' ? 'text-rose-600' : 'text-amber-500'}`} aria-hidden />
                      )}
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-900">{name}</p>
                        <p className="break-words text-sm text-slate-600">
                          {!f
                            ? 'Not sent yet'
                            : f.state === 'verified'
                              ? `${f.file_name} · checked by KashRoot`
                              : f.state === 'rejected'
                                ? `${f.file_name} · not accepted${f.note ? `: ${f.note}` : ''}. Send a new file.`
                                : `${f.file_name} · sent, waiting for KashRoot to check it`}
                        </p>
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <Btn theme={theme} size="sm" variant={f?.state === 'verified' ? 'ghost' : 'solid'} icon={FileUp} disabled={busy || !account} onClick={() => { setLicenceTarget(kind); licenceInput.current?.click(); }}>
                        {busy ? 'Sending…' : f ? 'Replace' : 'Upload'}
                      </Btn>
                      {f && (
                        <Btn theme={theme} size="sm" variant="danger" disabled={busy} onClick={() => void dropLicence(kind)}>
                          Remove
                        </Btn>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      )}

      {tab === 'payouts' && <div className="max-w-xl"><PayoutForm theme={theme} payout={payout} onSaved={setPayout} title="Where buyers pay you" intro="Buyers pay you here. Only someone with a live order sees these." /></div>}

      <Modal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title="Add a batch"
        footer={
          <>
            <Btn theme={theme} variant="ghost" onClick={() => setAddOpen(false)}>Cancel</Btn>
            <Btn theme={theme} icon={PlusCircle} onClick={addBatch}>Add batch</Btn>
          </>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field label="Product">
              <input className={INPUT} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. Captan 50% WP (500 g)" />
            </Field>
          </div>
          <Field label="Type">
            <select className={INPUT} value={draft.type} onChange={(e) => setDraft({ ...draft, type: e.target.value as ProductType })}>
              {TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
            </select>
          </Field>
          <Field label={draft.type === 'pesticide' ? 'CIB&RC registration no.' : 'Registration / FCO no. (optional)'}>
            <input className={INPUT} value={draft.registration} onChange={(e) => setDraft({ ...draft, registration: e.target.value })} placeholder="As printed on the pack" />
          </Field>
          <Field label="Batch code">
            <input className={`${INPUT} uppercase`} value={draft.batch} onChange={(e) => setDraft({ ...draft, batch: e.target.value })} placeholder="e.g. CP-25-0091" />
          </Field>
          <Field label="Expiry">
            <input type="date" className={INPUT} value={draft.expiry} onChange={(e) => setDraft({ ...draft, expiry: e.target.value })} />
          </Field>
          <Field label="Stock (units)">
            <input type="number" min={0} className={INPUT} value={draft.stock} onChange={(e) => setDraft({ ...draft, stock: e.target.value })} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Manufacturer">
              <input className={INPUT} value={draft.manufacturer} onChange={(e) => setDraft({ ...draft, manufacturer: e.target.value })} placeholder="As printed on the pack" />
            </Field>
          </div>
        </div>
      </Modal>
    </PortalShell>
  );
}

/** Ask KashRoot to verify this dealer; farmers then see “verified dealer” on its batches. */
function DealerVerification({ account }: { account: Account }) {
  const verified = account.staff.includes('DEALER') || account.staff.includes('ADMIN');
  const [status, setStatus] = useState<string | null | undefined>(undefined);
  const [form, setForm] = useState({ shop: account.business, licence: account.licence, phone: account.phone });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (verified) return;
    void myRoleRequest('DEALER', account.id).then((r) => setStatus(r?.status ?? null)).catch(() => setStatus(null));
  }, [account.id, verified]);

  const apply = async () => {
    if (form.licence.trim().length < 4) return toast.error('Enter your fertiliser or pesticide licence number.');
    setBusy(true);
    try {
      await requestStaffRole('DEALER', { name: form.shop.trim() || account.name, phone: form.phone, email: account.email, details: `Licence: ${form.licence.trim()}${account.district ? ` · ${account.district}` : ''}` });
      setStatus('pending');
      toast.success('Sent — the KashRoot admin will check your licence');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not send.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel theme={theme} title="KashRoot verified dealer" icon={ShieldCheck} className="mb-6">
      {verified ? (
        <p className="flex items-center gap-2 text-sm font-semibold text-forest-deep"><CheckCircle2 className="h-5 w-5" aria-hidden /> You are verified. Farmers checking your batches see “KashRoot-verified dealer”.</p>
      ) : status === 'pending' ? (
        <p className="text-sm text-slate-700">Your request is with the KashRoot admin. Until then farmers see your batches as registered by a dealer not yet verified.</p>
      ) : status === undefined ? null : (
        <form className="grid gap-4 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); void apply(); }}>
          <Field label="Shop name">
            <input className={INPUT} value={form.shop} onChange={(e) => setForm({ ...form, shop: e.target.value })} />
          </Field>
          <Field label="Licence number">
            <input className={INPUT} value={form.licence} onChange={(e) => setForm({ ...form, licence: e.target.value })} placeholder="Fertiliser / insecticide licence" />
          </Field>
          <Field label="Mobile">
            <input className={INPUT} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
          </Field>
          <Btn theme={theme} type="submit" icon={ShieldCheck} disabled={busy}>Get verified</Btn>
          {status === 'rejected' && <p className="text-sm text-rose-700 sm:col-span-4">Your last request was not approved. Check the licence number and try again.</p>}
        </form>
      )}
    </Panel>
  );
}
