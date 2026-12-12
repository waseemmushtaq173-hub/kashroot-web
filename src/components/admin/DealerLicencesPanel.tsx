'use client';

/**
 * Admin → Approvals → Dealer licence files: the licences dealers sent from Dealer → Compliance (dealer_licences,
 * lib/db/dealer). The admin opens the file, then marks it checked, or not accepted with a short reason the dealer sees.
 * Only a check here makes a licence show as checked to the dealer (kr_dealer_licence_check, admins only).
 */
import { useCallback, useEffect, useState } from 'react';
import { Check, ClipboardCheck, ExternalLink, X } from 'lucide-react';
import { toast } from '@/lib/client/toast';

import { RefreshBtn } from '@/components/admin/RefreshBtn';
import { Badge, Btn, EmptyState, INPUT, Panel, PORTAL_THEMES, Skeleton } from '@/components/portal/kit';
import { ago, dbMessage, isSetupMissing, SETUP_NEEDED } from '@/lib/db/client';
import { checkLicence, licenceBlob, licenceName, licencesToCheck, type LicenceToCheck } from '@/lib/db/dealer';
import { RTF_MIME, safeFileName } from '@/lib/rtf';

const theme = PORTAL_THEMES.admin ?? PORTAL_THEMES.expert;
const STATE = { sent: { label: 'Waiting', tone: 'amber' }, verified: { label: 'Checked', tone: 'green' }, rejected: { label: 'Not accepted', tone: 'red' } } as const;

export function DealerLicencesPanel() {
  const [rows, setRows] = useState<LicenceToCheck[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [reason, setReason] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      setRows(await licencesToCheck());
      setError(null);
    } catch (e) {
      const err = e as { message?: string; code?: string };
      setError(isSetupMissing(err) ? SETUP_NEEDED : dbMessage(err, 'Could not load the licence files.'));
      setRows([]);
    }
  }, []);
  useEffect(() => {
    let live = true;
    const run = async () => {
      if (live) await load();
    };
    void run();
    return () => {
      live = false;
    };
  }, [load]);

  const open = async (r: LicenceToCheck) => {
    try {
      const blob = await licenceBlob(r.dealer_id, r.kind);
      const url = URL.createObjectURL(blob);
      if (blob.type === RTF_MIME) {
        // Browsers cannot show an .rtf document: it is saved, to open in Word, WordPad or LibreOffice.
        const a = document.createElement('a');
        a.href = url;
        a.download = safeFileName(r.file_name, `data:${RTF_MIME};`, 'licence');
        document.body.appendChild(a);
        a.click();
        a.remove();
      } else window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not open the file.');
    }
  };
  const decide = async (r: LicenceToCheck, state: 'verified' | 'rejected') => {
    const key = `${r.dealer_id}:${r.kind}`;
    const note = reason[key]?.trim();
    if (state === 'rejected' && !note) return toast.error('Write in a few words why it is not accepted: the dealer sees it.');
    setBusy(key);
    try {
      await checkLicence(r.dealer_id, r.kind, state, note);
      toast.success(state === 'verified' ? 'Marked as checked' : 'Marked as not accepted');
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save the check.');
    } finally {
      setBusy(null);
    }
  };

  const waiting = (rows ?? []).filter((r) => r.state === 'sent').length;

  return (
    <Panel theme={theme} title={`Dealer licence files${waiting ? ` · ${waiting} waiting` : ''}`} icon={ClipboardCheck} className="lg:col-span-2" action={<RefreshBtn onRefresh={load} />}>
      {rows === null ? (
        <Skeleton label="Loading…" rows={2} />
      ) : error ? (
        <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-800">{error}</p>
      ) : rows.length === 0 ? (
        <EmptyState theme={theme} icon={ClipboardCheck} title="No licence files yet" text="Dealers send them from Dealer → Compliance. They appear here to be checked." />
      ) : (
        <ul className="space-y-3">
          {rows.map((r) => {
            const key = `${r.dealer_id}:${r.kind}`;
            return (
              <li key={key} data-licence-check={r.state} className="flex flex-col gap-3 rounded-2xl bg-white/80 p-4 ring-1 ring-slate-900/5 lg:flex-row lg:items-center lg:justify-between">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-semibold text-slate-900">
                    {r.dealer}
                    <Badge tone={STATE[r.state].tone}>{STATE[r.state].label}</Badge>
                    <span className="text-xs font-normal text-slate-500">{ago(r.sent_at)}</span>
                  </p>
                  <p className="mt-1 break-words text-sm text-slate-700">
                    {licenceName(r.kind)} · {r.file_name}
                    {r.email ? <span className="text-slate-500"> · {r.email}</span> : null}
                  </p>
                  {r.state === 'rejected' && r.note && <p className="mt-1 text-sm text-rose-800">Reason: {r.note}</p>}
                  {r.state === 'sent' && (
                    <input
                      className={`${INPUT} mt-2 max-w-md`}
                      aria-label={`Reason if not accepted, ${licenceName(r.kind)} from ${r.dealer}`}
                      placeholder="Reason, if not accepted (the dealer sees it)"
                      maxLength={300}
                      value={reason[key] ?? ''}
                      onChange={(e) => setReason((m) => ({ ...m, [key]: e.target.value }))}
                    />
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Btn theme={theme} size="sm" variant="soft" icon={ExternalLink} onClick={() => void open(r)}>{/\.rtf$/i.test(r.file_name) ? 'Save file (.rtf)' : 'Open file'}</Btn>
                  {r.state !== 'verified' && (
                    <Btn theme={theme} size="sm" icon={Check} disabled={busy === key} onClick={() => void decide(r, 'verified')}>Checked</Btn>
                  )}
                  {r.state === 'sent' && (
                    <Btn theme={theme} size="sm" variant="danger" icon={X} disabled={busy === key} onClick={() => void decide(r, 'rejected')}>Not accepted</Btn>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
