'use client';

import { Loader2 } from 'lucide-react';
import type { ReactNode } from 'react';

import { shownBodyIds } from '@/features/cad/documents/graph';
import type { MeasureOutcome } from '@/features/cad/engine/protocol';
import { useCad, useCadStoreApi } from '@/features/cad/state/CadStoreProvider';
import { currentMeasureOutcome, type FeatureStatus } from '@/features/cad/state/store';
import { formatMm, formatVolume } from '@/features/cad/types/units';

const SELECT = 'block w-full rounded-md border border-forest-line bg-white px-2.5 py-1.5 text-sm text-ink focus:border-forest focus:outline-none focus:ring-2 focus:ring-forest/20';

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <dt className="text-xs text-ink-soft">{label}</dt>
      <dd className="text-right font-mono text-xs tabular-nums text-ink">{children}</dd>
    </div>
  );
}

function BodyPicker({ id, label, value, options, onChange }: { id: string; label: string; value: string; options: { id: string; name: string }[]; onChange: (id: string) => void }) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs font-medium text-ink">
        {label}
      </label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={SELECT}>
        <option value="">Pick a body…</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </div>
  );
}

const point = (p: readonly number[]) => p.map((v) => formatMm(v, 1).replace(' mm', '')).join(', ');

/** The answer, in words and numbers. */
function Answer({ outcome, nameOf }: { outcome: Extract<MeasureOutcome, { ok: true }>; nameOf: (id: string) => string }) {
  const a = nameOf(outcome.a);
  const b = nameOf(outcome.b);
  if (outcome.contact === 'apart') {
    const gap = outcome.pointB.map((v, i) => Math.abs(v - outcome.pointA[i]));
    return (
      <>
        <p className="text-2xl font-semibold tabular-nums text-ink">{formatMm(outcome.distanceMm, 1)}</p>
        <p className="text-xs text-ink-soft">
          The shortest distance between {a} and {b}.
        </p>
        <dl className="divide-y divide-forest-line/60 border-y border-forest-line/60">
          <Row label="Along X">{formatMm(gap[0], 1)}</Row>
          <Row label="Along Y">{formatMm(gap[1], 1)}</Row>
          <Row label="Along Z">{formatMm(gap[2], 1)}</Row>
          <Row label={`Closest point on ${a}`}>{point(outcome.pointA)}</Row>
          <Row label={`Closest point on ${b}`}>{point(outcome.pointB)}</Row>
        </dl>
      </>
    );
  }
  if (outcome.contact === 'touching') {
    return (
      <>
        <p className="text-2xl font-semibold tabular-nums text-ink">0 mm</p>
        <p className="text-xs text-ink-soft">
          {a} and {b} touch, with no gap and no shared volume.
        </p>
      </>
    );
  }
  const shared = outcome.overlapMm3 ?? 0;
  if (outcome.contact === 'inside') {
    const [inner, outer] = outcome.inner === 'a' ? [a, b] : [b, a];
    return (
      <>
        <p className="text-base font-semibold text-red-700">
          {inner} is inside {outer}
        </p>
        <p className="text-xs text-ink-soft">All {formatVolume(shared)} of it is shared, so there is no clearance.</p>
      </>
    );
  }
  return (
    <>
      <p className="text-base font-semibold text-red-700">
        {a} and {b} overlap
      </p>
      <p className="text-xs text-ink-soft">They share {formatVolume(shared)}, so there is no clearance.</p>
    </>
  );
}

/** Why there is no answer yet, in words; null when it is being measured. */
function waitingReason(a: string, b: string, statusOf: (id: string) => FeatureStatus | undefined, nameOf: (id: string) => string, shown: string[]): string | null {
  if (!a || !b) return 'Pick two bodies: click them in the view, or choose them here.';
  if (a === b) return 'Pick two different bodies.';
  for (const id of [a, b]) {
    if (!shown.includes(id)) return `${nameOf(id)} is not shown in the view. Pick a body that is.`;
    const status = statusOf(id);
    if (status?.state === 'error') return `${nameOf(id)} could not be built, so it cannot be measured.`;
  }
  return null;
}

/** The Measure tool: pick two bodies, read the clearance between them. */
export function MeasurePanel() {
  const api = useCadStoreApi();
  const measure = useCad((s) => s.measure);
  const features = useCad((s) => s.features);
  const featureStatus = useCad((s) => s.featureStatus);
  const kernel = useCad((s) => s.kernel);
  const outcome = useCad((s) => currentMeasureOutcome(s));
  if (!measure) return null;

  const shown = shownBodyIds(features);
  const options = shown.map((id) => ({ id, name: features.find((f) => f.id === id)?.name ?? id }));
  const nameOf = (id: string) => features.find((f) => f.id === id)?.name ?? 'That body';
  const reason = waitingReason(measure.a, measure.b, (id) => featureStatus[id], nameOf, shown);

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-base font-semibold text-ink">Measure</h3>
        <p className="text-xs text-ink-soft">The clearance between two bodies. Click them in the view, or choose them here.</p>
      </div>
      <BodyPicker id="cad-measure-a" label="From" value={measure.a} options={options} onChange={(id) => api.getState().setMeasurePick('a', id)} />
      <BodyPicker id="cad-measure-b" label="To" value={measure.b} options={options} onChange={(id) => api.getState().setMeasurePick('b', id)} />

      <section aria-label="Clearance" aria-live="polite" className="space-y-2">
        {reason ? (
          <p className="text-xs text-ink-soft">{reason}</p>
        ) : kernel.phase === 'failed' ? (
          <p role="alert" className="text-xs text-red-700">
            The geometry kernel stopped, so nothing can be measured. {kernel.message}
          </p>
        ) : !outcome ? (
          <p className="flex items-center gap-2 text-xs text-ink-soft">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            Measuring…
          </p>
        ) : outcome.ok ? (
          <Answer outcome={outcome} nameOf={nameOf} />
        ) : (
          <p role="alert" className="text-xs text-red-700">
            {outcome.message}
          </p>
        )}
        {outcome?.ok && <p className="text-[11px] text-ink-soft">Measured by OpenCASCADE on the exact shapes, not the display mesh. It measures again when either body changes.</p>}
      </section>

      <button
        type="button"
        onClick={() => api.getState().closeMeasure()}
        className="w-full rounded-md border border-forest-line px-3 py-2 text-sm font-medium text-ink hover:bg-forest-soft"
      >
        Done
      </button>
    </div>
  );
}
