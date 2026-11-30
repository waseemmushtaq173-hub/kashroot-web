'use client';

import {
  ArrowLeft,
  ArrowUpFromLine,
  Axis3d,
  Box,
  Cylinder,
  Download,
  FilePlus,
  FolderOpen,
  Grid3x3,
  Maximize,
  Move3d,
  Octagon,
  PackageOpen,
  MousePointer2,
  PanelLeft,
  PanelRight,
  PenLine,
  Redo2,
  RotateCw,
  Ruler,
  Save,
  Settings,
  SquareRoundCorner,
  SquaresIntersect,
  Warehouse,
  Building2,
  SquaresSubtract,
  SquaresUnite,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';

import { useCloud } from '@/features/cad/persistence/CloudProvider';
import { useCad, useCadStoreApi } from '@/features/cad/state/CadStoreProvider';
import type { PanelName } from '@/features/cad/state/store';
import { TOOLS, TOOL_GROUP_LABELS, isToolAvailable, type ToolDef, type ToolGroup, type ToolId } from '@/features/cad/tools';
import { bodyIds, bodyKind } from '@/features/cad/documents/graph';
import { cx } from '@/features/cad/utils/cx';

const ICONS: Record<ToolId, LucideIcon> = {
  new: FilePlus,
  open: FolderOpen,
  save: Save,
  export: Download,
  undo: Undo2,
  redo: Redo2,
  select: MousePointer2,
  sketch: PenLine,
  extrude: ArrowUpFromLine,
  revolve: RotateCw,
  box: Box,
  cylinder: Cylinder,
  union: SquaresUnite,
  cut: SquaresSubtract,
  intersect: SquaresIntersect,
  shell: PackageOpen,
  chamber: Warehouse,
  store: Building2,
  fillet: SquareRoundCorner,
  chamfer: Octagon,
  move: Move3d,
  measure: Ruler,
  fit: Maximize,
  grid: Grid3x3,
  axes: Axis3d,
  settings: Settings,
};

const GROUP_ORDER: ToolGroup[] = ['file', 'edit', 'create', 'combine', 'modify', 'inspect', 'view'];

/**
 * `blocked` names why a built tool cannot run right now (no solid to cut,
 * nothing to undo). `label` replaces the tool's own name in the tooltip,
 * for "Undo Add Box 1".
 */
function ToolButton({ tool, pressed, onRun, blocked, label }: { tool: ToolDef; pressed: boolean | undefined; onRun: () => void; blocked?: string; label?: string }) {
  const Icon = ICONS[tool.id];
  const available = isToolAvailable(tool);
  const name = label ?? tool.label;
  const title = !available
    ? `${tool.label}: ${tool.hint} Arrives in phase ${tool.phase}.`
    : blocked
      ? `${name}: ${blocked}`
      : `${name}: ${tool.hint}${tool.shortcut ? ` (${tool.shortcut})` : ''}`;
  return (
    <button
      type="button"
      data-tool={tool.id}
      disabled={!available || Boolean(blocked)}
      aria-pressed={pressed}
      aria-label={available ? tool.label : `${tool.label}, arrives in phase ${tool.phase}`}
      title={title}
      onClick={onRun}
      className={cx(
        // Labels need about 1760 px for all twenty-six tools; narrower screens get 30 px icons with tooltips, so nothing scrolls off from 1024 px up.
        'relative my-1 flex min-w-[1.875rem] flex-col items-center justify-center gap-1 rounded-md px-1.5 transition-colors min-[1760px]:min-w-[3.25rem]',
        available && !blocked ? 'text-ink hover:bg-forest-soft' : 'cursor-not-allowed text-ink-soft/40',
        pressed && 'bg-forest-soft text-forest ring-1 ring-inset ring-forest/25',
      )}
    >
      <Icon className="h-[18px] w-[18px]" strokeWidth={1.75} aria-hidden />
      <span className="hidden text-[11px] leading-none min-[1760px]:block">{tool.label}</span>
      {!available && (
        <span className="absolute right-0.5 top-0.5 rounded bg-kr-neutral-100 px-1 font-mono text-[9px] leading-[14px] text-ink-soft" aria-hidden>
          P{tool.phase}
        </span>
      )}
    </button>
  );
}

function PanelToggle({ panel, label, icon: Icon }: { panel: PanelName; label: string; icon: LucideIcon }) {
  const api = useCadStoreApi();
  const open = useCad((s) => s.panels[panel]);
  return (
    <button
      type="button"
      aria-pressed={open}
      aria-label={label}
      title={open ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
      onClick={() => api.getState().setPanel(panel, !open)}
      className={cx('rounded-md p-2 transition-colors hover:bg-forest-soft', open ? 'text-forest' : 'text-ink-soft')}
    >
      <Icon className="h-[18px] w-[18px]" strokeWidth={1.75} aria-hidden />
    </button>
  );
}

export function Toolbar() {
  const api = useCadStoreApi();
  const cloud = useCloud();
  const activeTool = useCad((s) => s.activeTool);
  const showGrid = useCad((s) => s.showGrid);
  const showAxes = useCad((s) => s.showAxes);
  const settingsOpen = useCad((s) => s.settingsOpen);
  const projectName = useCad((s) => s.projectName);
  const undoLabel = useCad((s) => s.past[s.past.length - 1]?.label);
  const redoLabel = useCad((s) => s.future[0]?.label);
  // Shown bodies of each kind, as one string so the selector result is stable between renders.
  const counts = useCad((s) => {
    const ids = new Set(bodyIds(s.features));
    const shown = s.features.filter((f) => ids.has(f.id) && f.visible);
    const of = (kind: ReturnType<typeof bodyKind>) => shown.filter((f) => bodyKind(f) === kind).length;
    return `${of('solid')}:${of('sketch')}:${of('chamber')}`;
  });
  const [solidCount, sketchCount, chamberCount] = counts.split(':').map(Number);

  const blockedOf = (tool: ToolDef): string | undefined => {
    if (tool.id === 'undo' && !undoLabel) return 'Nothing to undo.';
    if (tool.id === 'redo' && !redoLabel) return 'Nothing to redo.';
    const have = tool.needs?.kind === 'sketch' ? sketchCount : tool.needs?.kind === 'body' ? solidCount + sketchCount + chamberCount : solidCount;
    if (tool.needs && have < tool.needs.count) return tool.needs.reason;
    return undefined;
  };
  const labelOf = (id: ToolId): string | undefined => {
    if (id === 'undo' && undoLabel) return `Undo ${undoLabel}`;
    if (id === 'redo' && redoLabel) return `Redo ${redoLabel}`;
    return undefined;
  };

  const pressedOf = (id: ToolId): boolean | undefined => {
    if (['select', 'box', 'cylinder', 'chamber', 'store', 'sketch', 'extrude', 'revolve', 'union', 'cut', 'intersect', 'shell', 'fillet', 'chamfer', 'move', 'measure'].includes(id)) return activeTool === id;
    if (id === 'grid') return showGrid;
    if (id === 'axes') return showAxes;
    if (id === 'settings') return settingsOpen;
    return undefined;
  };

  // Only tools of the current phase or earlier reach here: the rest are disabled buttons.
  const run = (id: ToolId) => {
    const s = api.getState();
    if (id === 'select') {
      s.cancelDraft();
      s.closeMeasure();
    } else if (id === 'measure') s.startMeasure();
    else if (id === 'box' || id === 'cylinder' || id === 'chamber' || id === 'store' || id === 'sketch' || id === 'extrude' || id === 'revolve') s.startDraft(id);
    else if (id === 'union' || id === 'cut' || id === 'intersect') s.startDraft('boolean', { op: id });
    else if (id === 'shell' || id === 'fillet' || id === 'chamfer') s.startDraft(id);
    else if (id === 'move') s.startDraft('transform');
    else if (id === 'undo') s.undo();
    else if (id === 'redo') s.redo();
    else if (id === 'new') s.newProject();
    else if (id === 'save') void cloud.save();
    else if (id === 'open') s.setProjectsOpen(true);
    else if (id === 'export') s.setExportOpen(true);
    else if (id === 'fit') s.requestView({ kind: 'fit' });
    else if (id === 'grid') s.toggleGrid();
    else if (id === 'axes') s.toggleAxes();
    else if (id === 'settings') s.setSettingsOpen(!s.settingsOpen);
  };

  return (
    <header className="flex h-14 shrink-0 items-stretch border-b border-forest-line bg-white">
      <div className="flex shrink-0 items-center gap-2 border-r border-forest-line pl-2 pr-3">
        <Link href="/" aria-label="Back to Kashroot" title="Back to Kashroot" className="rounded-md p-1.5 text-ink-soft hover:bg-forest-soft hover:text-ink">
          <ArrowLeft className="h-4 w-4" aria-hidden />
        </Link>
        {/* Hidden on tablets so every tool fits; the browser tab still names the page. */}
        <div className="hidden leading-tight min-[1180px]:block">
          {/* The product name keeps its own casing: KashForge, never KASHFORGE. */}
          <p className="flex items-center gap-1.5 text-[13px] font-bold tracking-tight text-forest">
            KashForge
            <span className="rounded bg-forest-soft px-1 py-px text-[9px] font-semibold uppercase tracking-wider text-forest">Beta</span>
          </p>
          <h1 className="max-w-[14rem] truncate text-sm font-semibold text-ink" title={projectName}>{projectName}</h1>
        </div>
      </div>

      <div role="toolbar" aria-label="Modelling tools" className="flex min-w-0 flex-1 items-stretch overflow-x-auto px-0.5">
        {GROUP_ORDER.map((group, i) => (
          <div key={group} role="group" aria-label={TOOL_GROUP_LABELS[group]} className={cx('flex shrink-0 items-stretch gap-0.5 px-0.5', i > 0 && 'border-l border-forest-line/70')}>
            {TOOLS.filter((t) => t.group === group).map((tool) => (
              <ToolButton key={tool.id} tool={tool} pressed={pressedOf(tool.id)} blocked={blockedOf(tool)} label={labelOf(tool.id)} onRun={() => run(tool.id)} />
            ))}
          </div>
        ))}
      </div>

      <div className="flex shrink-0 items-center gap-0.5 border-l border-forest-line px-2">
        <PanelToggle panel="tree" label="Model tree" icon={PanelLeft} />
        <PanelToggle panel="inspector" label="Properties" icon={PanelRight} />
      </div>
    </header>
  );
}
