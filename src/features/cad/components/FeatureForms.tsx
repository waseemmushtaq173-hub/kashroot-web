'use client';

import { AlertTriangle, Loader2, Plus, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { ChamberFields, ChamberFigures, SeeThroughToggle, StoreFields, StoreFigures } from '@/features/cad/components/ChamberPanel';
import { AngleInput, LengthInput } from '@/features/cad/components/LengthInput';
import type { ChamberParams } from '@/features/cad/documents/chamber';
import type { StoreParams } from '@/features/cad/documents/store';
import {
  ANGLE_LIMITS,
  CORNER_LIMITS,
  EDGE_RULES,
  EDGE_RULE_LABELS,
  EXTRUDE_DIRECTIONS,
  MAX_POLYGON_CORNERS,
  MIN_POLYGON_CORNERS,
  REVOLVE_AXES,
  SKETCH_PLANES,
  SKETCH_PROFILES,
  TURN_LIMITS,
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
  type EdgeRule,
  type ExtrudeDirection,
  type RevolveAxis,
  type SketchParams,
  type SketchPlane,
  type SketchProfile,
  type Feature,
  type FeatureType,
  type OpenSide,
  type ParamField,
  type ParamRecord,
  type ParamValue,
} from '@/features/cad/documents/features';
import { bodyIds, bodyKind, consumersOf, featureInputs, needsSketchInputs } from '@/features/cad/documents/graph';
import { PLANE_AXES, PLANE_LABELS, axisLabel, directionLabel, polygonCorners } from '@/features/cad/documents/sketch';
import { useCad, useCadStoreApi } from '@/features/cad/state/CadStoreProvider';
import type { FeatureStatus, OkStatus } from '@/features/cad/state/store';
import { formatArea, formatNumber, formatVolume } from '@/features/cad/types/units';
import { cx } from '@/features/cad/utils/cx';

const LENGTH_LIMITS = { size: SIZE_LIMITS, position: POSITION_LIMITS, thickness: THICKNESS_LIMITS, corner: CORNER_LIMITS } as const;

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
  // Sketches have their own form (SketchFields).
  sketch: [],
  extrude: [{ kind: 'size', legend: null }],
  revolve: [{ kind: 'turn', legend: null }],
  boolean: [],
  shell: [{ kind: 'thickness', legend: null }],
  fillet: [{ kind: 'size', legend: null }],
  chamfer: [{ kind: 'size', legend: null }],
  // Chambers and cold stores have their own forms (ChamberPanel.tsx).
  chamber: [],
  store: [],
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
              f.kind === 'angle' || f.kind === 'turn' ? (
                <AngleInput
                  key={f.key}
                  id={`${idPrefix}-${f.key}`}
                  label={f.label}
                  valueDeg={Number(params[f.key])}
                  minDeg={f.kind === 'turn' ? TURN_LIMITS.minDeg : ANGLE_LIMITS.minDeg}
                  maxDeg={f.kind === 'turn' ? TURN_LIMITS.maxDeg : ANGLE_LIMITS.maxDeg}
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

function EdgeRulePicker({ id, value, onChange }: { id: string; value: EdgeRule; onChange: (rule: EdgeRule) => void }) {
  return <Choice id={id} label="Edges" value={value} options={EDGE_RULES.map((rule) => ({ value: rule, label: EDGE_RULE_LABELS[rule] }))} onChange={onChange} />;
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

/** What an operation can use: shown bodies that are sketches (Extrude, Revolve) or solids (everything else). */
function useBodies(kind: 'sketch' | 'solid'): Feature[] {
  const features = useCad((s) => s.features);
  const ids = new Set(bodyIds(features));
  return features.filter((f) => ids.has(f.id) && f.visible && bodyKind(f) === kind);
}

function Choice<T extends string>({ id, label, value, options, onChange }: { id: string; label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs font-medium text-ink">
        {label}
      </label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value as T)} className={SELECT}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

const PROFILE_LABELS: Record<SketchProfile, string> = { rectangle: 'Rectangle', circle: 'Circle', polygon: 'Polygon' };

/** What a sketch is, in words: "rounded rectangle on the XY plane". */
function sketchKind(p: SketchParams): string {
  const shape = p.profile === 'rectangle' && p.cornerRadius > 0 ? 'rounded rectangle' : p.profile === 'polygon' ? `${p.points.length / 2}-corner polygon` : p.profile;
  return `${shape} on the ${p.plane} plane`;
}

/** A polygon's corners as rows of U and V, with add and remove. */
function PolygonEditor({ idPrefix, plane, points, onChange }: { idPrefix: string; plane: SketchPlane; points: number[]; onChange: (points: number[]) => void }) {
  const axes = PLANE_AXES[plane];
  const corners = polygonCorners(points);
  const setCorner = (i: number, j: 0 | 1, value: number) => {
    const next = [...points];
    next[i * 2 + j] = value;
    onChange(next);
  };
  return (
    <fieldset className="space-y-2">
      <Legend>Corners, in order round the outline</Legend>
      {corners.map(([u, v], i) => (
        <div key={i} className="flex items-end gap-1.5" role="group" aria-label={`Corner ${i + 1}`}>
          <span className="w-5 pb-2 text-right font-mono text-[11px] text-ink-soft">{i + 1}</span>
          <div className="min-w-0 flex-1">
            <LengthInput id={`${idPrefix}-p${i}u`} label={`${axes.u}`} valueMm={u} rules={POSITION_LIMITS} onCommit={(mm) => setCorner(i, 0, mm)} />
          </div>
          <div className="min-w-0 flex-1">
            <LengthInput id={`${idPrefix}-p${i}v`} label={`${axes.v}`} valueMm={v} rules={POSITION_LIMITS} onCommit={(mm) => setCorner(i, 1, mm)} />
          </div>
          <button
            type="button"
            aria-label={`Remove corner ${i + 1}`}
            title={`Remove corner ${i + 1}`}
            disabled={corners.length <= MIN_POLYGON_CORNERS}
            onClick={() => onChange(points.filter((_, k) => k !== i * 2 && k !== i * 2 + 1))}
            className="mb-1 rounded p-1 text-ink-soft hover:bg-forest-soft disabled:opacity-30"
          >
            <X className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
      ))}
      <button
        type="button"
        disabled={corners.length >= MAX_POLYGON_CORNERS}
        onClick={() => {
          // A new corner halfway along the closing edge, so the outline stays valid.
          const [a, b] = [corners[corners.length - 1], corners[0]];
          onChange([...points, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
        }}
        className="flex items-center gap-1 rounded border border-forest-line px-2 py-1 text-xs text-ink hover:bg-forest-soft disabled:opacity-40"
      >
        <Plus className="h-3.5 w-3.5" aria-hidden /> Add corner
      </button>
    </fieldset>
  );
}

/** Plane, profile kind and the profile's sizes, for a new or existing sketch. */
function SketchFields({ idPrefix, params, onChange, onValidityChange }: {
  idPrefix: string;
  params: SketchParams;
  onChange: (key: string, value: ParamValue) => void;
  onValidityChange?: (key: string, valid: boolean) => void;
}) {
  const axes = PLANE_AXES[params.plane];
  const length = (key: string, label: string, valueMm: number, rules: typeof SIZE_LIMITS | typeof POSITION_LIMITS | typeof CORNER_LIMITS) => (
    <LengthInput key={key} id={`${idPrefix}-${key}`} label={label} valueMm={valueMm} rules={rules} onCommit={(mm) => onChange(key, mm)} onValidityChange={(valid) => onValidityChange?.(key, valid)} />
  );
  return (
    <div className="space-y-4">
      <fieldset className="space-y-2.5">
        <Legend>Plane</Legend>
        <Choice id={`${idPrefix}-plane`} label="Datum plane" value={params.plane} options={SKETCH_PLANES.map((pl) => ({ value: pl, label: PLANE_LABELS[pl] }))} onChange={(pl) => onChange('plane', pl)} />
        {length('offset', `Plane position (${axes.normalAxis})`, params.offset, POSITION_LIMITS)}
      </fieldset>
      <fieldset>
        <Legend>Outline</Legend>
        <div className="flex overflow-hidden rounded-md border border-forest-line" role="radiogroup" aria-label="Outline">
          {SKETCH_PROFILES.map((profile) => (
            <button
              key={profile}
              type="button"
              role="radio"
              aria-checked={params.profile === profile}
              onClick={() => onChange('profile', profile)}
              className={cx('flex-1 border-l border-forest-line px-2 py-1.5 text-xs font-medium first:border-l-0', params.profile === profile ? 'bg-forest text-white' : 'text-ink hover:bg-forest-soft')}
            >
              {PROFILE_LABELS[profile]}
            </button>
          ))}
        </div>
      </fieldset>
      {params.profile === 'rectangle' && (
        <fieldset className="space-y-2.5">
          {length('u', `Corner ${axes.u}`, params.u, POSITION_LIMITS)}
          {length('v', `Corner ${axes.v}`, params.v, POSITION_LIMITS)}
          {length('width', `Width (along ${axes.u})`, params.width, SIZE_LIMITS)}
          {length('height', `Height (along ${axes.v})`, params.height, SIZE_LIMITS)}
          {length('cornerRadius', 'Corner radius', params.cornerRadius, CORNER_LIMITS)}
        </fieldset>
      )}
      {params.profile === 'circle' && (
        <fieldset className="space-y-2.5">
          {length('u', `Centre ${axes.u}`, params.u, POSITION_LIMITS)}
          {length('v', `Centre ${axes.v}`, params.v, POSITION_LIMITS)}
          {length('radius', 'Radius', params.radius, SIZE_LIMITS)}
        </fieldset>
      )}
      {params.profile === 'polygon' && <PolygonEditor idPrefix={idPrefix} plane={params.plane} points={params.points} onChange={(points) => onChange('points', points)} />}
    </div>
  );
}

function DirectionPicker({ id, plane, value, onChange }: { id: string; plane: SketchPlane; value: ExtrudeDirection; onChange: (d: ExtrudeDirection) => void }) {
  return <Choice id={id} label="Direction" value={value} options={EXTRUDE_DIRECTIONS.map((d) => ({ value: d, label: directionLabel(plane, d) }))} onChange={onChange} />;
}

function AxisPicker({ id, plane, value, onChange }: { id: string; plane: SketchPlane; value: RevolveAxis; onChange: (a: RevolveAxis) => void }) {
  return <Choice id={id} label="Axis" value={value} options={REVOLVE_AXES.map((a) => ({ value: a, label: axisLabel(plane, a) }))} onChange={onChange} />;
}

/** The plane of the sketch an Extrude or Revolve uses, for naming directions and axes; XY until one is picked. */
function usePlaneOf(sketchId: string): SketchPlane {
  return useCad((s) => {
    const f = s.features.find((x) => x.id === sketchId);
    return f?.type === 'sketch' ? f.params.plane : 'XY';
  });
}

function submitLabel(type: FeatureType, params: ParamRecord): string {
  if (type === 'box' || type === 'cylinder' || type === 'sketch' || type === 'chamber' || type === 'store') return `Create ${FEATURE_INFO[type].label.toLowerCase()}`;
  return `Apply ${featureLabel({ type, params }).toLowerCase()}`;
}

/** The form shown while a new feature is being set up, before it exists. */
export function DraftForm() {
  const api = useCadStoreApi();
  const draft = useCad((s) => s.draft);
  const solids = useBodies('solid');
  const sketches = useBodies('sketch');
  const sketchPlane = usePlaneOf(String(draft?.params.target ?? ''));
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

      {type === 'sketch' && <SketchFields idPrefix="cad-draft" params={params as unknown as SketchParams} onChange={set} onValidityChange={markValidity} />}
      {type === 'chamber' && (
        <>
          <ChamberFigures params={params as unknown as ChamberParams} />
          <ChamberFields idPrefix="cad-draft" params={params as unknown as ChamberParams} onChange={set} onValidityChange={markValidity} />
        </>
      )}
      {type === 'store' && (
        <>
          <StoreFigures params={params as unknown as StoreParams} />
          <StoreFields idPrefix="cad-draft" params={params as unknown as StoreParams} onChange={set} onSides={(sides) => set('sides', sides)} onValidityChange={markValidity} />
        </>
      )}
      {(type === 'extrude' || type === 'revolve') && (
        <SolidPicker id="cad-draft-target" label="Sketch" value={String(params.target)} options={sketches} onChange={(id) => set('target', id)} />
      )}
      {type === 'extrude' && <DirectionPicker id="cad-draft-direction" plane={sketchPlane} value={params.direction as ExtrudeDirection} onChange={(d) => set('direction', d)} />}
      {type === 'revolve' && <AxisPicker id="cad-draft-axis" plane={sketchPlane} value={params.axis as RevolveAxis} onChange={(a) => set('axis', a)} />}
      {type === 'boolean' && (
        <>
          <OpPicker value={params.op as BooleanOp} onChange={(op) => set('op', op)} />
          <SolidPicker id="cad-draft-target" label="Target" value={String(params.target)} options={solids} onChange={(id) => set('target', id)} />
          <ToolsPicker options={solids.filter((b) => b.id !== params.target)} selected={params.tools as string[]} onChange={(tools) => set('tools', tools)} />
        </>
      )}
      {(type === 'shell' || type === 'fillet' || type === 'chamfer' || type === 'transform') && (
        <SolidPicker id="cad-draft-target" label="Solid" value={String(params.target)} options={solids} onChange={(id) => set('target', id)} />
      )}
      {(type === 'fillet' || type === 'chamfer') && <EdgeRulePicker id="cad-draft-edges" value={params.edges as EdgeRule} onChange={(rule) => set('edges', rule)} />}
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

function Measurements({ status, isSketch }: { status: OkStatus; isSketch: boolean }) {
  const { min, max } = status.bounds;
  const sizes = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  return (
    <section aria-label="Measurements" className="space-y-1">
      <dl className="divide-y divide-forest-line/60 border-y border-forest-line/60">
        {!isSketch && <Row label="Volume">{formatVolume(status.volumeMm3)}</Row>}
        <Row label={isSketch ? 'Enclosed area' : 'Surface area'}>{formatArea(status.areaMm2)}</Row>
        <Row label="Overall size">
          {(isSketch ? sizes.filter((d) => d > 1e-6) : sizes).map((d) => formatNumber(d)).join(' × ')} mm
        </Row>
      </dl>
      <p className="text-[11px] text-ink-soft">Measured by OpenCASCADE from the exact {isSketch ? 'face' : 'solid'}, not from the display mesh.</p>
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
  const [updateError, setUpdateError] = useState<string | null>(null);
  const update = (key: string, value: ParamValue) => {
    const result = api.getState().updateFeatureParam(feature.id, key, value);
    setUpdateError(result.ok ? null : result.error);
  };
  const inputPlane = usePlaneOf(feature.type === 'extrude' || feature.type === 'revolve' ? feature.params.target : '');

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-base font-semibold text-ink">{feature.name}</h3>
        <p className="text-xs text-ink-soft">
          {feature.type === 'sketch' ? `${label} · ${sketchKind(feature.params)}` : feature.type === 'chamber' ? `${label} · cold-store room` : feature.type === 'store' ? `${label} · building with ${feature.params.count} chamber${feature.params.count === 1 ? '' : 's'}` : `${label} · solid`}
          {consumer ? ` · part of ${consumer.name}` : ''}
        </p>
      </div>
      <BuildState status={status} />
      {feature.type === 'chamber' ? (
        // OpenCASCADE's panel volume only when it is for these values, not a rebuild still running.
        <ChamberFigures params={feature.params} panelVolumeMm3={status?.state === 'ok' ? status.volumeMm3 : undefined} />
      ) : feature.type === 'store' ? (
        <StoreFigures params={feature.params} panelVolumeMm3={status?.state === 'ok' ? status.volumeMm3 : undefined} />
      ) : (
        shown && <Measurements status={shown} isSketch={feature.type === 'sketch'} />
      )}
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
          <p className="text-[11px] text-ink-soft">
            {needsSketchInputs(feature)
              ? `Edit the sketch and ${feature.name} follows. To use another sketch, delete it and apply a new one.`
              : `Edit these and ${feature.name} follows. To use other solids, delete it and apply a new one.`}
          </p>
        </section>
      )}

      {feature.type === 'sketch' && <SketchFields idPrefix={`cad-${feature.id}`} params={feature.params} onChange={update} />}
      {feature.type === 'chamber' && (
        <>
          <SeeThroughToggle />
          <ChamberFields idPrefix={`cad-${feature.id}`} params={feature.params} onChange={update} />
        </>
      )}
      {feature.type === 'store' && (
        <>
          <SeeThroughToggle />
          <StoreFields idPrefix={`cad-${feature.id}`} params={feature.params} onChange={update} onSides={(sides) => update('sides', sides)} />
        </>
      )}
      {feature.type === 'extrude' && <DirectionPicker id={`cad-${feature.id}-direction`} plane={inputPlane} value={feature.params.direction} onChange={(d) => update('direction', d)} />}
      {feature.type === 'revolve' && <AxisPicker id={`cad-${feature.id}-axis`} plane={inputPlane} value={feature.params.axis} onChange={(a) => update('axis', a)} />}
      {feature.type === 'boolean' && <OpPicker value={feature.params.op} onChange={(op) => update('op', op)} />}
      {(feature.type === 'fillet' || feature.type === 'chamfer') && <EdgeRulePicker id={`cad-${feature.id}-edges`} value={feature.params.edges} onChange={(rule) => update('edges', rule)} />}
      <NumberFields idPrefix={`cad-${feature.id}`} type={feature.type} params={feature.params as ParamRecord} onCommit={update} />
      {updateError && (
        <p role="alert" className="text-xs text-red-700">
          {updateError}
        </p>
      )}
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
