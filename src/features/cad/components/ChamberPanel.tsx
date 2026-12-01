'use client';

import { useMemo, type ReactNode } from 'react';

import { AmountInput, LengthInput } from '@/features/cad/components/LengthInput';
import { CHAMBER_FIELDS, CHAMBER_GROUP_LABELS, STORAGE_LABELS, STORAGES, type ChamberField, type ChamberGroup, type ChamberParams } from '@/features/cad/documents/chamber';
import { arrangeChambers, storeChamber, STORE_CHAMBER_FIELDS, STORE_FIELDS, STORE_GROUP_LABELS, STORE_SIDE_LABELS, STORE_SIDES, type StoreParams } from '@/features/cad/documents/store';
import { chamberFigures, chamberLayout, MAX_DRAWN_BINS, storeFigures, type Figure } from '@/features/cad/modules/coldstore/layout';
import { useCad, useCadStoreApi } from '@/features/cad/state/CadStoreProvider';
import { cx } from '@/features/cad/utils/cx';

function Legend({ children }: { children: ReactNode }) {
  return <legend className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">{children}</legend>;
}

type Field = Omit<ChamberField, 'group'>;

interface FieldProps {
  idPrefix: string;
  params: Record<string, number | string>;
  onChange: (key: string, value: number) => void;
  /** A choice from a list: what is stored, or which sides of the passage. */
  onChoice: (key: string, value: string) => void;
  onValidityChange?: (key: string, valid: boolean) => void;
}

const SELECT = 'block w-full rounded-md border border-forest-line bg-white px-2.5 py-1.5 text-sm text-ink focus:border-forest focus:outline-none focus:ring-2 focus:ring-forest/20';

function Choice({ id, label, value, options, onChange }: { id: string; label: string; value: string; options: { value: string; label: string }[]; onChange: (v: string) => void }) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs font-medium text-ink">
        {label}
      </label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={SELECT}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** One number field of a chamber or store: a length, a count or a weight. */
function NumberField({ f, idPrefix, params, onChange, onValidityChange }: FieldProps & { f: Field }) {
  const common = {
    id: `${idPrefix}-${f.key}`,
    label: params.storage === 'cartons' && f.cartonLabel ? f.cartonLabel : f.label,
    hint: f.hint,
    onCommit: (v: number) => onChange(f.key, v),
    onValidityChange: (valid: boolean) => onValidityChange?.(f.key, valid),
  };
  if (f.kind === 'count' || f.kind === 'mass') {
    const noun = f.kind === 'mass' ? 'kg' : f.key === 'coolers' ? 'units' : f.key === 'count' ? 'chambers' : 'bins';
    return <AmountInput {...common} value={Number(params[f.key])} unit={noun} rules={{ min: f.min, max: f.max, whole: f.kind === 'count', unit: f.kind === 'mass' ? 'kg' : undefined, noun }} />;
  }
  return <LengthInput {...common} valueMm={Number(params[f.key])} rules={{ minMm: f.min, maxMm: f.max, allowZero: f.min <= 0, allowNegative: f.min < 0 }} />;
}

function Group({ legend, fields, children, ...rest }: FieldProps & { legend: string; fields: readonly Field[]; children?: ReactNode }) {
  return (
    <fieldset className="space-y-2.5">
      <Legend>{legend}</Legend>
      {children}
      {fields
        .filter((f) => !f.only || f.only === rest.params.storage)
        .map((f) => (
          <NumberField key={f.key} f={f} {...rest} />
        ))}
    </fieldset>
  );
}

/** What the chamber holds: bins or crates on the floor, or cartons on racked places. */
function StorageChoice({ idPrefix, params, onChoice }: Pick<FieldProps, 'idPrefix' | 'params' | 'onChoice'>) {
  return (
    <Choice
      id={`${idPrefix}-storage`}
      label="Stored as"
      value={String(params.storage)}
      options={STORAGES.map((s) => ({ value: s, label: STORAGE_LABELS[s] }))}
      onChange={(v) => onChoice('storage', v)}
    />
  );
}

const CHAMBER_GROUPS = Object.keys(CHAMBER_GROUP_LABELS) as ChamberGroup[];

/** Every setting of a chamber, grouped the way you would measure one. */
export function ChamberFields(props: FieldProps & { params: ChamberParams }) {
  return (
    <div className="space-y-4">
      {CHAMBER_GROUPS.map((group) => (
        <Group key={group} legend={CHAMBER_GROUP_LABELS[group]} fields={CHAMBER_FIELDS.filter((f) => f.group === group)} {...props}>
          {group === 'bins' && <StorageChoice {...props} />}
        </Group>
      ))}
    </div>
  );
}

/** A store's building, entrance and chambers, then the settings every chamber shares. */
export function StoreFields(props: FieldProps & { params: StoreParams }) {
  return (
    <div className="space-y-4">
      {(['building', 'entrance', 'chambers'] as const).map((group) => (
        <Group key={group} legend={STORE_GROUP_LABELS[group]} fields={STORE_FIELDS.filter((f) => f.group === group)} {...props}>
          {group === 'chambers' && (
            <Choice
              id={`${props.idPrefix}-sides`}
              label="Where they stand"
              value={props.params.sides}
              options={STORE_SIDES.map((s) => ({ value: s, label: STORE_SIDE_LABELS[s] }))}
              onChange={(v) => props.onChoice('sides', v)}
            />
          )}
        </Group>
      ))}
      {CHAMBER_GROUPS.filter((g) => g !== 'position').map((group) => (
        <Group key={group} legend={`Each chamber: ${CHAMBER_GROUP_LABELS[group].toLowerCase()}`} fields={STORE_CHAMBER_FIELDS.filter((f) => f.group === group)} {...props}>
          {group === 'bins' && <StorageChoice {...props} />}
        </Group>
      ))}
      <Group
        legend={CHAMBER_GROUP_LABELS.position}
        fields={CHAMBER_FIELDS.filter((f) => f.group === 'position').map((f) => (f.key === 'z' ? { ...f, hint: 'The building’s outer corner at the front, left and bottom.' } : f))}
        {...props}
      />
    </div>
  );
}

function FigureList({ label, figures, problems, notes, children }: { label: string; figures: Figure[]; problems: string[]; notes: string[]; children?: ReactNode }) {
  return (
    <section aria-label={label} className="space-y-2">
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
      {problems.map((p) => (
        <p key={p} role="alert" className="text-xs text-red-700">
          {p}
        </p>
      ))}
      {notes.map((n) => (
        <p key={n} className={cx('rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-900')}>
          {n}
        </p>
      ))}
      {children}
      <p className="text-[11px] text-ink-soft">
        Stacks are laid out by the same rules as Kashroot&rsquo;s chamber maps. Refrigeration load and cooling performance are not estimated here.
      </p>
    </section>
  );
}

/**
 * The chamber's figures, each with how it is worked out, and what the
 * designer should know. `panelVolumeMm3` is OpenCASCADE's measurement once
 * the chamber is built.
 */
export function ChamberFigures({ params, panelVolumeMm3 }: { params: ChamberParams; panelVolumeMm3?: number }) {
  const layout = useMemo(() => chamberLayout(params), [params]);
  return (
    <FigureList label="Chamber figures" figures={chamberFigures(params, layout, panelVolumeMm3)} problems={layout.problems} notes={layout.notes}>
      {layout.drawStacks && <p className="text-[11px] text-ink-soft">The view draws whole stacks: more than 20,000 bins are too many to draw one by one.</p>}
    </FigureList>
  );
}

/** The store's figures, with where its chambers stand and what does not fit. */
export function StoreFigures({ params, panelVolumeMm3 }: { params: StoreParams; panelVolumeMm3?: number }) {
  const arrangement = useMemo(() => arrangeChambers(params), [params]);
  const one = useMemo(() => chamberLayout(storeChamber(params)), [params]);
  return (
    <FigureList
      label="Store figures"
      figures={storeFigures(params, arrangement, panelVolumeMm3)}
      problems={[...arrangement.problems, ...one.problems.map((p) => `Each chamber: ${p}`)]}
      notes={[...arrangement.notes, ...one.notes.map((n) => `Each chamber: ${n}`)]}
    >
      {params.count * one.bins > MAX_DRAWN_BINS && (
        <p className="text-[11px] text-ink-soft">The view draws whole stacks: more than {MAX_DRAWN_BINS.toLocaleString('en-IN')} in the store are too many to draw one by one. The figures count each one.</p>
      )}
    </FigureList>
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
