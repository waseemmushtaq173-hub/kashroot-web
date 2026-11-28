'use client';

import { AlertTriangle, Loader2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { LengthInput } from '@/features/cad/components/LengthInput';
import { FEATURE_INFO, MAX_NAME_LENGTH, POSITION_LIMITS, SIZE_LIMITS, type Feature, type FeatureType, type ParamField } from '@/features/cad/documents/features';
import { useCad, useCadStoreApi } from '@/features/cad/state/CadStoreProvider';
import type { FeatureStatus, OkStatus } from '@/features/cad/state/store';
import { formatArea, formatNumber, formatVolume } from '@/features/cad/types/units';

function ParamFields({
  idPrefix,
  type,
  params,
  onCommit,
  onValidityChange,
}: {
  idPrefix: string;
  type: FeatureType;
  params: Record<string, number>;
  onCommit: (key: string, mm: number) => void;
  onValidityChange?: (key: string, valid: boolean) => void;
}) {
  const info = FEATURE_INFO[type];
  const group = (kind: ParamField['kind'], legend: string, hint?: string) => (
    <fieldset className="space-y-2.5">
      <legend className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">{legend}</legend>
      {info.fields
        .filter((f) => f.kind === kind)
        .map((f) => (
          <LengthInput
            key={f.key}
            id={`${idPrefix}-${f.key}`}
            label={f.label}
            valueMm={params[f.key]}
            rules={kind === 'size' ? SIZE_LIMITS : POSITION_LIMITS}
            onCommit={(mm) => onCommit(f.key, mm)}
            onValidityChange={(valid) => onValidityChange?.(f.key, valid)}
          />
        ))}
      {hint && <p className="text-xs text-ink-soft">{hint}</p>}
    </fieldset>
  );
  return (
    <div className="space-y-4">
      {group('size', 'Size')}
      {group('position', 'Position', info.positionHint)}
    </div>
  );
}

/** The form shown while a new box or cylinder is being set up, before it exists. */
export function DraftForm() {
  const api = useCadStoreApi();
  const draft = useCad((s) => s.draft);
  const [invalid, setInvalid] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  if (!draft) return null;
  const label = FEATURE_INFO[draft.type].label;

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
        <p className="text-xs text-ink-soft">Values in millimetres. You can change every one of them later.</p>
      </div>
      <ParamFields
        idPrefix="cad-draft"
        type={draft.type}
        params={draft.params}
        onCommit={(key, mm) => api.getState().setDraftParam(key, mm)}
        onValidityChange={(key, valid) =>
          setInvalid((prev) => {
            const next = new Set(prev);
            if (valid) next.delete(key);
            else next.add(key);
            return next;
          })
        }
      />
      {error && (
        <p role="alert" className="text-xs text-red-700">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={invalid.size > 0}
          className="flex-1 rounded-md bg-forest px-3 py-2 text-sm font-semibold text-white hover:bg-forest-deep disabled:cursor-not-allowed disabled:opacity-50"
        >
          Create {label.toLowerCase()}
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

function NameField({ feature }: { feature: Feature }) {
  const api = useCadStoreApi();
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const result = api.getState().renameFeature(feature.id, draft);
    if (result.ok) {
      setDraft(null);
      setError(null);
    } else setError(result.error);
  };
  return (
    <div className="space-y-1">
      <label htmlFor="cad-feature-name" className="block text-xs font-medium text-ink">
        Name
      </label>
      <input
        id="cad-feature-name"
        type="text"
        maxLength={MAX_NAME_LENGTH}
        value={draft ?? feature.name}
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
            e.currentTarget.blur();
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

/** Properties of a selected box or cylinder: editable values, build state and measurements. */
export function FeatureProperties({ feature }: { feature: Feature }) {
  const api = useCadStoreApi();
  const status = useCad((s) => s.featureStatus[feature.id]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const info = FEATURE_INFO[feature.type];
  const shown: OkStatus | undefined = status?.state === 'ok' ? status : status?.lastOk;

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-base font-semibold text-ink">{feature.name}</h3>
        <p className="text-xs text-ink-soft">{info.label} · solid</p>
      </div>
      <BuildState status={status} />
      {shown && <Measurements status={shown} />}
      <NameField feature={feature} />
      <ParamFields
        idPrefix={`cad-${feature.id}`}
        type={feature.type}
        params={feature.params as Record<string, number>}
        onCommit={(key, mm) => api.getState().updateFeatureParam(feature.id, key, mm)}
      />
      <label className="flex items-center gap-2 text-sm text-ink">
        <input
          type="checkbox"
          checked={feature.visible}
          onChange={(e) => api.getState().setFeatureVisible(feature.id, e.target.checked)}
          className="rounded border-forest-line text-forest focus:ring-forest/30"
        />
        Show in the view
      </label>
      <div className="border-t border-forest-line pt-3">
        {confirmDelete ? (
          <div className="space-y-2" role="group" aria-label="Confirm delete">
            <p className="text-xs text-ink">Delete {feature.name}? Undo arrives in phase 3, so this cannot be taken back yet.</p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => api.getState().removeFeature(feature.id)}
                className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-700"
              >
                Delete
              </button>
              <button type="button" onClick={() => setConfirmDelete(false)} className="rounded-md border border-forest-line px-3 py-1.5 text-sm text-ink hover:bg-forest-soft">
                Keep it
              </button>
            </div>
          </div>
        ) : (
          <button type="button" onClick={() => setConfirmDelete(true)} className="text-sm font-medium text-red-700 hover:underline">
            Delete {info.label.toLowerCase()}…
          </button>
        )}
      </div>
    </div>
  );
}
