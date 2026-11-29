'use client';

import { AlertTriangle, Loader2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { AngleInput, LengthInput } from '@/features/cad/components/LengthInput';
import {
  ANGLE_LIMITS,
  BOOLEAN_HINTS,
  BOOLEAN_LABELS,
  BOOLEAN_OPS,
  FEATURE_INFO,
  MAX_NAME_LENGTH,
  OPEN_SIDES,
  OPEN_SIDE_LABELS,
  POSITION_LIMITS,
  SIZE_LIMITS,
  THICKNESS_LIMITS,
  featureLabel,
  validateParams,
  type BooleanOp,
  type Feature,
  type FeatureType,
  type OpenSide,
  type ParamField,
  type ParamRecord,
  type ParamValue,
} from '@/features/cad/documents/features';
import { bodyIds, consumersOf, featureInputs } from '@/features/cad/documents/graph';
import { useCad, useCadStoreApi } from '@/features/cad/state/CadStoreProvider';
import type { FeatureStatus, OkStatus } from '@/features/cad/state/store';
import { formatArea, formatNumber, formatVolume } from '@/features/cad/types/units';
import { cx } from '@/features/cad/utils/cx';

const LENGTH_LIMITS = { size: SIZE_LIMITS, position: POSITION_LIMITS, thickness: THICKNESS_LIMITS } as const;

/** How each feature type groups its number fields. */
const FIELD_GROUPS: Record<FeatureType, { kind: ParamField['kind']; legend: string | null }[]> = {
  box: [
    { kind: 'size', legend: 'Size' },
    { kind: 'position', legend: 'Position' },
  ],
  cylinder: [
    { kind: 'size', legend: 'Size' },
    { kind: 'position', legend: 'Position' },
  ],
  boolean: [],
  shell: [{ kind: 'thickness', legend: null }],
  transform: [
    { kind: 'position', legend: 'Move by' },
    { kind: 'angle', legend: 'Turn' },
  ],
};

function Legend({ children }: { children: ReactNode }) {
  return <legend className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">{children}</legend>;
}

function NumberFields({
  idPrefix,
  type,
  params,
  onCommit,
  onValidityChange,
}: {
  idPrefix: string;
  type: FeatureType;
  params: ParamRecord;
  onCommit: (key: string, value: number) => void;
  onValidityChange?: (key: string, valid: boolean) => void;
}) {
  const info = FEATURE_INFO[type];
  return (
    <div className="space-y-4">
      {FIELD_GROUPS[type].map(({ kind, legend }) => (
        <fieldset key={kind} className="space-y-2.5">
          {legend && <Legend>{legend}</Legend>}
          {info.fields
            .filter((f) => f.kind === kind)
            .map((f) =>
              f.kind === 'angle' ? (
                <AngleInput
                  key={f.key}
                  id={`${idPrefix}-${f.key}`}
                  label={f.label}
                  valueDeg={Number(params[f.key])}
                  minDeg={ANGLE_LIMITS.minDeg}
                  maxDeg={ANGLE_LIMITS.maxDeg}
                  onCommit={(v) => onCommit(f.key, v)}
                  onValidityChange={(valid) => onValidityChange?.(f.key, valid)}
                />
              ) : (
                <LengthInput
                  key={f.key}
                  id={`${idPrefix}-${f.key}`}
                  label={f.label}
                  valueMm={Number(params[f.key])}
                  rules={LENGTH_LIMITS[f.kind]}
                  onCommit={(v) => onCommit(f.key, v)}
                  onValidityChange={(valid) => onValidityChange?.(f.key, valid)}
                />
              ),
            )}
          {kind === 'position' && (type === 'box' || type === 'cylinder') && <p className="text-xs text-ink-soft">{info.hint}</p>}
        </fieldset>
      ))}
    </div>
  );
}

const SELECT = 'block w-full rounded-md border border-forest-line bg-white px-2.5 py-1.5 text-sm text-ink focus:border-forest focus:outline-none focus:ring-2 focus:ring-forest/20';

function SolidPicker({ id, label, value, options, onChange }: { id: string; label: string; value: string; options: Feature[]; onChange: (id: string) => void }) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs font-medium text-ink">
        {label}
      </label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={SELECT}>
        {value === '' && <option value="">Choose a solid…</option>}
        {options.map((f) => (
          <option key={f.id} value={f.id}>
            {f.name}
          </option>
        ))}
      </select>
    </div>
  );
}

function ToolsPicker({ options, selected, onChange }: { options: Feature[]; selected: string[]; onChange: (tools: string[]) => void }) {
  return (
    <fieldset className="space-y-1.5">
      <Legend>Tools</Legend>
      {options.length === 0 && <p className="text-xs text-ink-soft">No other solids to use. Add one first.</p>}
      {options.map((f) => (
        <label key={f.id} className="flex items-center gap-2 text-sm text-ink">
          <input
            type="checkbox"
            checked={selected.includes(f.id)}
            onChange={(e) => onChange(e.target.checked ? [...selected, f.id] : selected.filter((t) => t !== f.id))}
            className="rounded border-forest-line text-forest focus:ring-forest/30"
          />
          {f.name}
        </label>
      ))}
    </fieldset>
  );
}

function OpPicker({ value, onChange }: { value: BooleanOp; onChange: (op: BooleanOp) => void }) {
  return (
    <fieldset>
      <Legend>Operation</Legend>
      <div className="flex overflow-hidden rounded-md border border-forest-line" role="radiogroup" aria-label="Operation">
        {BOOLEAN_OPS.map((op) => (
          <button
            key={op}
            type="button"
            role="radio"
            aria-checked={value === op}
            onClick={() => onChange(op)}
            className={cx('flex-1 border-l border-forest-line px-2 py-1.5 text-xs font-medium first:border-l-0', value === op ? 'bg-forest text-white' : 'text-ink hover:bg-forest-soft')}
          >
            {BOOLEAN_LABELS[op]}
          </button>
        ))}
      </div>
      <p className="mt-1.5 text-xs text-ink-soft">{BOOLEAN_HINTS[value]}</p>
    </fieldset>
  );
}

function OpenSidePicker({ id, value, onChange }: { id: string; value: OpenSide; onChange: (side: OpenSide) => void }) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs font-medium text-ink">
        Leave open
      </label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value as OpenSide)} className={SELECT}>
        {OPEN_SIDES.map((side) => (
          <option key={side} value={side}>
            {OPEN_SIDE_LABELS[side]}
          </option>
        ))}
      </select>
    </div>
  );
}

/** The solids an operation can use: bodies that are shown. */
function useBodies(): Feature[] {
  const features = useCad((s) => s.features);
  const ids = new Set(bodyIds(features));
  return features.filter((f) => ids.has(f.id) && f.visible);
}

function submitLabel(type: FeatureType, params: ParamRecord): string {
  if (type === 'box' || type === 'cylinder') return `Create ${FEATURE_INFO[type].label.toLowerCase()}`;
  return `Apply ${featureLabel({ type, params }).toLowerCase()}`;
}

/** The form shown while a new feature is being set up, before it exists. */
export function DraftForm() {
  const api = useCadStoreApi();
  const draft = useCad((s) => s.draft);
  const bodies = useBodies();
  const [invalid, setInvalid] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  if (!draft) return null;

  const { type, params } = draft;
  const label = featureLabel({ type, params });
  const set = (key: string, value: ParamValue) => api.getState().setDraftParam(key, value);
  const ready = validateParams(type, params);
  const markValidity = (key: string, valid: boolean) =>
    setInvalid((prev) => {
      const next = new Set(prev);
      if (valid) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <form
      aria-label={`New ${label.toLowerCase()}`}
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (invalid.size > 0) return;
        const result = api.getState().commitDraft();
        setError(result.ok ? null : result.error);
      }}
    >
      <div>
        <h3 className="text-base font-semibold text-ink">New {label.toLowerCase()}</h3>
        <p className="text-xs text-ink-soft">{type === 'box' || type === 'cylinder' ? 'Values in millimetres. You can change every one of them later.' : FEATURE_INFO[type].hint}</p>
      </div>

      {type === 'boolean' && (
        <>
          <OpPicker value={params.op as BooleanOp} onChange={(op) => set('op', op)} />
          <SolidPicker id="cad-draft-target" label="Target" value={String(params.target)} options={bodies} onChange={(id) => set('target', id)} />
          <ToolsPicker options={bodies.filter((b) => b.id !== params.target)} selected={params.tools as string[]} onChange={(tools) => set('tools', tools)} />
        </>
      )}
      {(type === 'shell' || type === 'transform') && (
        <SolidPicker id="cad-draft-target" label="Solid" value={String(params.target)} options={bodies} onChange={(id) => set('target', id)} />
      )}
      <NumberFields idPrefix="cad-draft" type={type} params={params} onCommit={set} onValidityChange={markValidity} />
      {type === 'shell' && <OpenSidePicker id="cad-draft-open" value={params.open as OpenSide} onChange={(side) => set('open', side)} />}

      {error && (
        <p role="alert" className="text-xs text-red-700">
          {error}
        </p>
      )}
      {!ready.ok && invalid.size === 0 && <p className="text-xs text-ink-soft">{ready.error}</p>}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={invalid.size > 0 || !ready.ok}
          className="flex-1 rounded-md bg-forest px-3 py-2 text-sm font-semibold text-white hover:bg-forest-deep disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitLabel(type, params)}
        </button>
        <button
          type="button"
          onClick={() => api.getState().cancelDraft()}
          className="rounded-md border border-forest-line px-3 py-2 text-sm font-medium text-ink hover:bg-forest-soft"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <dt className="text-xs text-ink-soft">{label}</dt>
      <dd className="text-right font-mono text-xs tabular-nums text-ink">{children}</dd>
    </div>
  );
}

function Measurements({ status }: { status: OkStatus }) {
  const { min, max } = status.bounds;
  return (
    <section aria-label="Measurements" className="space-y-1">
      <dl className="divide-y divide-forest-line/60 border-y border-forest-line/60">
        <Row label="Volume">{formatVolume(status.volumeMm3)}</Row>
        <Row label="Surface area">{formatArea(status.areaMm2)}</Row>
        <Row label="Overall size">
          {formatNumber(max[0] - min[0])} × {formatNumber(max[1] - min[1])} × {formatNumber(max[2] - min[2])} mm
        </Row>
      </dl>
      <p className="text-[11px] text-ink-soft">Measured by OpenCASCADE from the exact solid, not from the display mesh.</p>
    </section>
  );
}

function BuildState({ status }: { status: FeatureStatus | undefined }) {
  const kernel = useCad((s) => s.kernel);
  if (!status || status.state === 'building') {
    const waiting =
      kernel.phase === 'loading'
        ? `Waiting for the geometry kernel to load (${Math.round(kernel.progress * 100)}%).`
        : kernel.phase === 'failed'
          ? 'The geometry kernel is not running. Use Retry in the status bar.'
          : 'Building…';
    return (
      <p className="flex items-center gap-2 text-xs text-ink-soft" role="status">
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
        {waiting}
      </p>
    );
  }
  if (status.state === 'error') {
    return (
      <div role="alert" className="flex gap-2 rounded-md border border-red-200 bg-red-50 p-2 text-xs text-red-800">
        <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
        <p>
          {status.message}
          {status.lastOk ? ' The view still shows the last shape that worked.' : ''}
        </p>
      </div>
    );
  }
  return null;
}

function NameField({ id, value, onRename, label = 'Name' }: { id: string; value: string; onRename: (name: string) => { ok: boolean; error?: string }; label?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const result = onRename(draft);
    if (result.ok) {
      setDraft(null);
      setError(null);
    } else setError(result.error ?? 'That name cannot be used.');
  };
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs font-medium text-ink">
        {label}
      </label>
      <input
        id={id}
        type="text"
        maxLength={MAX_NAME_LENGTH * 2}
        value={draft ?? value}
        aria-invalid={error ? true : undefined}
        onChange={(e) => {
          setDraft(e.target.value);
          setError(null);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          } else if (e.key === 'Escape') {
            setDraft(null);
            setError(null);
          }
        }}
        className="block w-full rounded-md border border-forest-line px-2.5 py-1.5 text-sm text-ink focus:border-forest focus:outline-none focus:ring-2 focus:ring-forest/20"
      />
      {error && (
        <p role="alert" className="text-xs text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}

export { NameField };

/** Properties of a selected feature: build state, measurements, and its editable values. */
export function FeatureProperties({ feature }: { feature: Feature }) {
  const api = useCadStoreApi();
  const features = useCad((s) => s.features);
  const status = useCad((s) => s.featureStatus[feature.id]);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const consumerId = consumersOf(features).get(feature.id);
  const consumer = consumerId ? features.find((f) => f.id === consumerId) : undefined;
  const inputs = featureInputs(feature)
    .map((id) => features.find((f) => f.id === id))
    .filter((f): f is Feature => Boolean(f));
  const shown: OkStatus | undefined = status?.state === 'ok' ? status : status?.lastOk;
  const label = featureLabel(feature);
  const update = (key: string, value: ParamValue) => api.getState().updateFeatureParam(feature.id, key, value);

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-base font-semibold text-ink">{feature.name}</h3>
        <p className="text-xs text-ink-soft">
          {label} · solid{consumer ? ` · part of ${consumer.name}` : ''}
        </p>
      </div>
      <BuildState status={status} />
      {shown && <Measurements status={shown} />}
      <NameField id="cad-feature-name" value={feature.name} onRename={(name) => api.getState().renameFeature(feature.id, name)} />

      {inputs.length > 0 && (
        <section aria-label="Built from" className="space-y-1.5">
          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Built from</h4>
          <div className="flex flex-wrap gap-1.5">
            {inputs.map((input, i) => (
              <button
                key={input.id}
                type="button"
                onClick={() => api.getState().select({ kind: 'feature', id: input.id })}
                className="rounded border border-forest-line px-2 py-0.5 text-xs text-ink hover:bg-forest-soft"
              >
                {feature.type === 'boolean' ? (i === 0 ? 'Target: ' : 'Tool: ') : ''}
                {input.name}
              </button>
            ))}
          </div>
          <p className="text-[11px] text-ink-soft">Edit these and {feature.name} follows. To use other solids, delete it and apply a new one.</p>
        </section>
      )}

      {feature.type === 'boolean' && <OpPicker value={feature.params.op} onChange={(op) => update('op', op)} />}
      <NumberFields idPrefix={`cad-${feature.id}`} type={feature.type} params={feature.params as ParamRecord} onCommit={update} />
      {feature.type === 'shell' && <OpenSidePicker id={`cad-${feature.id}-open`} value={feature.params.open} onChange={(side) => update('open', side)} />}

      {!consumer && (
        <label className="flex items-center gap-2 text-sm text-ink">
          <input
            type="checkbox"
            checked={feature.visible}
            onChange={(e) => api.getState().setFeatureVisible(feature.id, e.target.checked)}
            className="rounded border-forest-line text-forest focus:ring-forest/30"
          />
          Show in the view
        </label>
      )}
      <div className="space-y-1 border-t border-forest-line pt-3">
        {consumer ? (
          <p className="text-xs text-ink-soft">To delete this, delete {consumer.name} first.</p>
        ) : (
          <button
            type="button"
            onClick={() => {
              const result = api.getState().removeFeature(feature.id);
              setDeleteError(result.ok ? null : result.error);
            }}
            className="text-sm font-medium text-red-700 hover:underline"
            title="Undo (Ctrl+Z) brings it back."
          >
            Delete {feature.name}
          </button>
        )}
        {deleteError && (
          <p role="alert" className="text-xs text-red-700">
            {deleteError}
          </p>
        )}
      </div>
    </div>
  );
}
