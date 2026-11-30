'use client';

import { useMemo, type ReactNode } from 'react';

import { AmountInput, LengthInput } from '@/features/cad/components/LengthInput';
import { CHAMBER_FIELDS, CHAMBER_GROUP_LABELS, type ChamberGroup, type ChamberParams } from '@/features/cad/documents/chamber';
import { chamberFigures, chamberLayout } from '@/features/cad/modules/coldstore/layout';
import { useCad, useCadStoreApi } from '@/features/cad/state/CadStoreProvider';

function Legend({ children }: { children: ReactNode }) {
  return <legend className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">{children}</legend>;
}

const GROUPS = Object.keys(CHAMBER_GROUP_LABELS) as ChamberGroup[];

/** Every setting of a chamber, grouped the way you would measure one. */
export function ChamberFields({ idPrefix, params, onChange, onValidityChange }: {
  idPrefix: string;
  params: ChamberParams;
  onChange: (key: string, value: number) => void;
  onValidityChange?: (key: string, valid: boolean) => void;
}) {
  return (
    <div className="space-y-4">
      {GROUPS.map((group) => (
        <fieldset key={group} className="space-y-2.5">
          <Legend>{CHAMBER_GROUP_LABELS[group]}</Legend>
          {CHAMBER_FIELDS.filter((f) => f.group === group).map((f) => {
            const common = {
              id: `${idPrefix}-${f.key}`,
              label: f.label,
              hint: 'hint' in f ? f.hint : undefined,
              onCommit: (v: number) => onChange(f.key, v),
              onValidityChange: (valid: boolean) => onValidityChange?.(f.key, valid),
            };
            return f.kind === 'count' || f.kind === 'mass' ? (
              <AmountInput
                key={f.key}
                {...common}
                value={params[f.key]}
                unit={f.kind === 'mass' ? 'kg' : f.key === 'coolers' ? 'units' : 'bins'}
                rules={{ min: f.min, max: f.max, whole: f.kind === 'count', unit: f.kind === 'mass' ? 'kg' : undefined, noun: f.kind === 'mass' ? 'kg' : f.key === 'coolers' ? 'units' : 'bins' }}
              />
            ) : (
              <LengthInput
                key={f.key}
                {...common}
                valueMm={params[f.key]}
                rules={{ minMm: f.min, maxMm: f.max, allowZero: f.min <= 0, allowNegative: f.min < 0 }}
              />
            );
          })}
        </fieldset>
      ))}
    </div>
  );
}

/**
 * The chamber's figures, each with how it is worked out, and what the
 * designer should know. `panelVolumeMm3` is OpenCASCADE's measurement once
 * the chamber is built.
 */
export function ChamberFigures({ params, panelVolumeMm3 }: { params: ChamberParams; panelVolumeMm3?: number }) {
  const layout = useMemo(() => chamberLayout(params), [params]);
  const figures = chamberFigures(params, layout, panelVolumeMm3);
  return (
    <section aria-label="Chamber figures" className="space-y-2">
      <dl className="divide-y divide-forest-line/60 border-y border-forest-line/60">
        {figures.map((f) => (
          <div key={f.label} className="py-1.5">
            <div className="flex items-baseline justify-between gap-3">
              <dt className="text-xs text-ink-soft">{f.label}</dt>
              <dd className="text-right font-mono text-xs tabular-nums text-ink">{f.value}</dd>
            </div>
            <p className="mt-0.5 text-[11px] text-ink-soft">{f.formula}</p>
          </div>
        ))}
      </dl>
      {layout.problems.map((p) => (
        <p key={p} role="alert" className="text-xs text-red-700">
          {p}
        </p>
      ))}
      {layout.notes.map((n) => (
        <p key={n} className="rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
          {n}
        </p>
      ))}
      {layout.drawStacks && <p className="text-[11px] text-ink-soft">The view draws whole stacks: more than 20,000 bins are too many to draw one by one.</p>}
      <p className="text-[11px] text-ink-soft">
        Stacks are laid out by the same rules as Kashroot&rsquo;s chamber maps. Refrigeration load and cooling performance are not estimated here.
      </p>
    </section>
  );
}

export function SeeThroughToggle() {
  const api = useCadStoreApi();
  const on = useCad((s) => s.seeThrough);
  return (
    <label className="flex items-center gap-2 text-sm text-ink">
      <input
        type="checkbox"
        checked={on}
        onChange={(e) => api.getState().setSeeThrough(e.target.checked)}
        className="rounded border-forest-line text-forest focus:ring-forest/30"
      />
      See through the panels
    </label>
  );
}
