'use client';

import { AlertTriangle, ArrowUpFromLine, Box, ChevronDown, ChevronRight, Cylinder, Eye, EyeOff, Loader2, Move3d, Octagon, Warehouse, Building2, PackageOpen, PenLine, RotateCw, Square, SquareRoundCorner, SquaresIntersect, SquaresSubtract, SquaresUnite } from 'lucide-react';
import { useState } from 'react';

import { PanelHeader } from '@/features/cad/components/PanelHeader';
import { DATUM_PLANES } from '@/features/cad/datums';
import type { Feature } from '@/features/cad/documents/features';
import { bodyIds, featureInputs } from '@/features/cad/documents/graph';
import { useCad, useCadStoreApi } from '@/features/cad/state/CadStoreProvider';
import { cx } from '@/features/cad/utils/cx';

function VisibilityButton({ visible, name, onToggle }: { visible: boolean; name: string; onToggle: () => void }) {
  const label = visible ? `Hide ${name}` : `Show ${name}`;
  return (
    <button type="button" onClick={onToggle} aria-label={label} title={label} className="rounded p-1 text-ink-soft hover:bg-forest-soft hover:text-ink">
      {visible ? <Eye className="h-3.5 w-3.5" aria-hidden /> : <EyeOff className="h-3.5 w-3.5" aria-hidden />}
    </button>
  );
}

/** The icon for a feature: its type, or for a Boolean its operation. */
function FeatureIcon({ feature, className }: { feature: Feature; className: string }) {
  switch (feature.type) {
    case 'box':
      return <Box className={className} aria-hidden />;
    case 'cylinder':
      return <Cylinder className={className} aria-hidden />;
    case 'sketch':
      return <PenLine className={className} aria-hidden />;
    case 'extrude':
      return <ArrowUpFromLine className={className} aria-hidden />;
    case 'revolve':
      return <RotateCw className={className} aria-hidden />;
    case 'shell':
      return <PackageOpen className={className} aria-hidden />;
    case 'fillet':
      return <SquareRoundCorner className={className} aria-hidden />;
    case 'chamfer':
      return <Octagon className={className} aria-hidden />;
    case 'transform':
      return <Move3d className={className} aria-hidden />;
    case 'chamber':
      return <Warehouse className={className} aria-hidden />;
    case 'store':
      return <Building2 className={className} aria-hidden />;
    case 'boolean':
      if (feature.params.op === 'union') return <SquaresUnite className={className} aria-hidden />;
      if (feature.params.op === 'cut') return <SquaresSubtract className={className} aria-hidden />;
      return <SquaresIntersect className={className} aria-hidden />;
  }
}

function FeatureNode({ feature, depth, byId, expanded, onToggle }: {
  feature: Feature;
  depth: number;
  byId: ReadonlyMap<string, Feature>;
  expanded: ReadonlySet<string>;
  onToggle: (id: string) => void;
}) {
  const api = useCadStoreApi();
  const st = useCad((s) => s.featureStatus[feature.id]);
  const selected = useCad((s) => s.selection?.kind === 'feature' && s.selection.id === feature.id);
  const hovered = useCad((s) => s.hover?.kind === 'feature' && s.hover.id === feature.id);
  const inputs = featureInputs(feature).map((id) => byId.get(id)).filter((f): f is Feature => Boolean(f));
  const isOpen = expanded.has(feature.id);
  // Inputs (depth > 0) are part of an operation: always selectable for editing, no eye of their own.
  const isBody = depth === 0;
  const selectable = !isBody || feature.visible;

  return (
    <li>
      <div className="flex items-center gap-1" style={{ paddingLeft: depth * 14 }}>
        {inputs.length > 0 ? (
          <button
            type="button"
            aria-expanded={isOpen}
            aria-label={isOpen ? `Hide what ${feature.name} is built from` : `Show what ${feature.name} is built from`}
            onClick={() => onToggle(feature.id)}
            className="rounded p-0.5 text-ink-soft hover:bg-forest-soft"
          >
            {isOpen ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
          </button>
        ) : (
          <span className="w-[18px] shrink-0" />
        )}
        <button
          type="button"
          data-feature={feature.id}
          aria-current={selected ? 'true' : undefined}
          disabled={!selectable}
          title={selectable ? `Select ${feature.name}` : `${feature.name} is hidden. Show it to select it.`}
          onClick={() => api.getState().select({ kind: 'feature', id: feature.id })}
          onMouseEnter={() => selectable && api.getState().setHover({ kind: 'feature', id: feature.id })}
          onMouseLeave={() => {
            const { hover: h, setHover } = api.getState();
            if (h?.kind === 'feature' && h.id === feature.id) setHover(null);
          }}
          className={cx(
            'flex min-w-0 flex-1 items-center gap-2 rounded px-1.5 py-1 text-left',
            selected ? 'bg-forest text-white' : hovered ? 'bg-forest-soft text-ink' : 'text-ink hover:bg-forest-soft',
            !isBody && !selected && 'text-ink-soft',
            !selectable && 'cursor-default text-ink-soft/60 hover:bg-transparent',
          )}
        >
          <FeatureIcon feature={feature} className={cx('h-3.5 w-3.5 shrink-0', selected ? 'text-white' : 'text-ink-soft')} />
          <span className="flex-1 truncate">{feature.name}</span>
          {st?.state === 'building' && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-label="Building" />}
          {st?.state === 'error' && (
            <span title={st.message} className="shrink-0">
              <AlertTriangle className={cx('h-3.5 w-3.5', selected ? 'text-white' : 'text-red-600')} aria-label={`Error: ${st.message}`} />
            </span>
          )}
        </button>
        {isBody ? (
          <VisibilityButton visible={feature.visible} name={feature.name} onToggle={() => api.getState().setFeatureVisible(feature.id, !feature.visible)} />
        ) : (
          <span className="w-[22px] shrink-0" />
        )}
      </div>
      {isOpen && inputs.length > 0 && (
        <ul className="space-y-px">
          {inputs.map((input) => (
            <FeatureNode key={input.id} feature={input} depth={depth + 1} byId={byId} expanded={expanded} onToggle={onToggle} />
          ))}
        </ul>
      )}
    </li>
  );
}

/** Bodies at the top, in model order; each operation opens to show what it is built from. */
function FeatureList() {
  const features = useCad((s) => s.features);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

  if (features.length === 0) {
    return (
      <div className="rounded-md border border-dashed border-forest-line px-3 py-3 text-xs text-ink-soft">
        <p className="font-medium text-ink">No features yet.</p>
        <p className="mt-1">Add a box, a cylinder or a sketch from the toolbar. Extrude or revolve sketches into solids, then combine, hollow or move them.</p>
      </div>
    );
  }

  const byId = new Map(features.map((f) => [f.id, f]));
  const bodies = new Set(bodyIds(features));
  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <ul className="space-y-px">
      {features
        .filter((f) => bodies.has(f.id))
        .map((f) => (
          <FeatureNode key={f.id} feature={f} depth={0} byId={byId} expanded={expanded} onToggle={toggle} />
        ))}
    </ul>
  );
}

/** The model tree: the origin's datum planes, then the model's features in the order they were made. */
export function FeatureTree() {
  const api = useCadStoreApi();
  const visible = useCad((s) => s.datumVisible);
  const selection = useCad((s) => s.selection);
  const hover = useCad((s) => s.hover);
  const expanded = useCad((s) => s.originExpanded);
  const allVisible = DATUM_PLANES.every((p) => visible[p.id]);

  return (
    <nav aria-label="Model tree" className="flex h-full flex-col bg-white">
      <PanelHeader title="Model" closeLabel="Hide model tree" onClose={() => api.getState().setPanel('tree', false)} />
      <div className="flex-1 space-y-4 overflow-y-auto p-2 text-sm">
        <section aria-label="Origin">
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => api.getState().setOriginExpanded(!expanded)}
              className="flex flex-1 items-center gap-1 rounded px-1 py-1 text-left font-medium text-ink hover:bg-forest-soft"
            >
              {expanded ? <ChevronDown className="h-3.5 w-3.5 text-ink-soft" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5 text-ink-soft" aria-hidden />}
              Origin
            </button>
            <VisibilityButton visible={allVisible} name="all origin planes" onToggle={() => api.getState().setAllDatumsVisible(!allVisible)} />
          </div>
          {expanded && (
            <ul className="mt-0.5 space-y-px pl-4">
              {DATUM_PLANES.map((plane) => {
                const shown = visible[plane.id];
                const selected = selection?.kind === 'datum' && selection.id === plane.id;
                const hovered = hover?.kind === 'datum' && hover.id === plane.id;
                return (
                  <li key={plane.id} className="flex items-center gap-1">
                    <button
                      type="button"
                      data-datum={plane.id}
                      aria-current={selected ? 'true' : undefined}
                      disabled={!shown}
                      title={shown ? `Select the ${plane.name}` : `${plane.name} is hidden. Show it to select it.`}
                      onClick={() => api.getState().select({ kind: 'datum', id: plane.id })}
                      onMouseEnter={() => shown && api.getState().setHover({ kind: 'datum', id: plane.id })}
                      onMouseLeave={() => {
                        const { hover: h, setHover } = api.getState();
                        if (h?.kind === 'datum' && h.id === plane.id) setHover(null);
                      }}
                      className={cx(
                        'flex flex-1 items-center gap-2 rounded px-1.5 py-1 text-left',
                        selected ? 'bg-forest text-white' : hovered ? 'bg-forest-soft text-ink' : 'text-ink hover:bg-forest-soft',
                        !shown && 'cursor-default text-ink-soft/60 hover:bg-transparent',
                      )}
                    >
                      <Square className={cx('h-3.5 w-3.5', selected ? 'text-white' : 'text-ink-soft')} aria-hidden />
                      <span className="flex-1">{plane.name}</span>
                      <span className={cx('text-xs', selected ? 'text-white/80' : 'text-ink-soft')}>{plane.role}</span>
                    </button>
                    <VisibilityButton visible={shown} name={plane.name} onToggle={() => api.getState().setDatumVisible(plane.id, !shown)} />
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section aria-labelledby="cad-features-heading">
          <h3 id="cad-features-heading" className="px-1 pb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">
            Features
          </h3>
          <FeatureList />
        </section>
      </div>
    </nav>
  );
}
