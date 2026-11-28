/**
 * Workspace state: the model's features, what is selected, what the view
 * shows, the geometry kernel's status, and requests to move the camera.
 *
 * The features are the model. Meshes never live here: they are display
 * caches owned by the viewport (engine/meshCache.ts). The full versioned
 * document and its undo history join this store in phase 3.
 *
 * A vanilla Zustand store (no React import), created once per workspace by
 * CadStoreProvider, so tests can drive it directly.
 */
import { createStore } from 'zustand/vanilla';

import { DATUM_PLANES, type DatumId } from '@/features/cad/datums';
import {
  FEATURE_INFO,
  MAX_FEATURES,
  MAX_NAME_LENGTH,
  featureKey,
  newFeatureId,
  nextFeatureName,
  validateParams,
  type Feature,
  type FeatureType,
} from '@/features/cad/documents/features';
import type { KernelStatus } from '@/features/cad/engine/KernelClient';
import type { Bounds, KernelErrorCode } from '@/features/cad/engine/protocol';
import type { ToolId } from '@/features/cad/tools';
import type { ViewPreset } from '@/features/cad/utils/camera';
import { DEFAULT_GRID_MM, isValidGridSpacing, type Point2 } from '@/features/cad/utils/grid';

export type Selection = { kind: 'datum'; id: DatumId } | { kind: 'feature'; id: string } | null;

export type ViewCommand = { kind: 'fit' } | { kind: 'preset'; preset: ViewPreset };

export type PanelName = 'tree' | 'inspector';

export type OkStatus = { state: 'ok'; key: string; volumeMm3: number; areaMm2: number; bounds: Bounds };

/**
 * `lastOk` remembers the last solid that built. The viewport keeps showing
 * it while a rebuild runs or after one fails, and it comes back when the
 * values are set back to what built.
 */
export type FeatureStatus =
  | OkStatus
  | { state: 'building'; lastOk?: OkStatus }
  | { state: 'error'; key: string; code: KernelErrorCode; message: string; lastOk?: OkStatus };

function lastOkOf(status: FeatureStatus | undefined): OkStatus | undefined {
  if (!status) return undefined;
  return status.state === 'ok' ? status : status.lastOk;
}

/** What a build reports per feature, without the mesh. */
export type BuildSummary =
  | { id: string; key: string; state: 'ok'; volumeMm3: number; areaMm2: number; bounds: Bounds }
  | { id: string; key: string; state: 'error'; code: KernelErrorCode; message: string };

export interface Draft {
  /** New for every draft started, so its form starts clean. */
  id: number;
  type: FeatureType;
  params: Record<string, number>;
}

export type ActionResult = { ok: true; id: string } | { ok: false; error: string };

export interface CadState {
  activeTool: ToolId;
  features: Feature[];
  featureStatus: Record<string, FeatureStatus>;
  /** The feature being created, while its form is open. */
  draft: Draft | null;
  /** Frame the view once the feature just created has its first mesh. */
  fitPending: boolean;
  kernel: KernelStatus;
  selection: Selection;
  hover: Selection;
  showGrid: boolean;
  showAxes: boolean;
  gridMm: number;
  snap: boolean;
  datumVisible: Record<DatumId, boolean>;
  originExpanded: boolean;
  /** Where the pointer meets the floor plane (z = 0), snapped when snapping is on; null when off the canvas. */
  cursorMm: Point2 | null;
  /** The latest camera request. `seq` changes on every request, so asking for the same view twice still runs. */
  viewCommand: (ViewCommand & { seq: number }) | null;
  panels: Record<PanelName, boolean>;
  settingsOpen: boolean;
  licencesOpen: boolean;

  select: (selection: Selection) => void;
  setHover: (selection: Selection) => void;
  startDraft: (type: FeatureType) => void;
  setDraftParam: (key: string, mm: number) => void;
  cancelDraft: () => void;
  commitDraft: () => ActionResult;
  updateFeatureParam: (id: string, key: string, mm: number) => ActionResult;
  renameFeature: (id: string, name: string) => ActionResult;
  setFeatureVisible: (id: string, visible: boolean) => void;
  removeFeature: (id: string) => void;
  applyBuild: (results: readonly BuildSummary[], removed: readonly string[], unchanged: readonly string[]) => void;
  clearFitPending: () => void;
  setKernel: (status: KernelStatus) => void;
  toggleGrid: () => void;
  toggleAxes: () => void;
  setGridMm: (mm: number) => boolean;
  setSnap: (on: boolean) => void;
  setDatumVisible: (id: DatumId, visible: boolean) => void;
  setAllDatumsVisible: (visible: boolean) => void;
  setOriginExpanded: (expanded: boolean) => void;
  setCursor: (point: Point2 | null) => void;
  requestView: (command: ViewCommand) => void;
  setPanel: (panel: PanelName, open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  setLicencesOpen: (open: boolean) => void;
}

export function sameSelection(a: Selection, b: Selection): boolean {
  if (a === null || b === null) return a === b;
  return a.kind === b.kind && a.id === b.id;
}

const allDatums = (visible: boolean) =>
  Object.fromEntries(DATUM_PLANES.map((d) => [d.id, visible])) as Record<DatumId, boolean>;

/** Gap left between a new feature and the right-hand end of the model. */
const PLACEMENT_GAP_MM = 500;

/**
 * Where a new feature goes: at the origin in an empty model, else just past
 * the model's +X end. `reachBackMm` is how far the new shape extends behind
 * its own X position: 0 for a box (placed by its corner), the radius for a
 * cylinder (placed by its centre), so the gap is kept either way.
 */
export function placementX(statuses: Record<string, FeatureStatus>, reachBackMm = 0): number {
  let right = -Infinity;
  for (const s of Object.values(statuses)) {
    const ok = lastOkOf(s);
    if (ok) right = Math.max(right, ok.bounds.max[0]);
  }
  return Number.isFinite(right) ? Math.ceil((right + PLACEMENT_GAP_MM + reachBackMm) / 100) * 100 : 0;
}

export interface CadStoreOptions {
  /** Start with the side panels closed (small screens). */
  compact?: boolean;
}

export function createCadStore(options: CadStoreOptions = {}) {
  let seq = 0;
  return createStore<CadState>()((set, get) => {
    const findFeature = (id: string) => get().features.find((f) => f.id === id);
    const isVisible = (s: Selection): boolean => {
      if (s === null) return true;
      if (s.kind === 'datum') return get().datumVisible[s.id];
      return findFeature(s.id)?.visible ?? false;
    };
    const replaceFeature = (next: Feature, rebuild: boolean) =>
      set((s) => ({
        features: s.features.map((f) => (f.id === next.id ? next : f)),
        featureStatus: rebuild ? { ...s.featureStatus, [next.id]: { state: 'building', lastOk: lastOkOf(s.featureStatus[next.id]) } } : s.featureStatus,
      }));

    return {
      activeTool: 'select',
      features: [],
      featureStatus: {},
      draft: null,
      fitPending: false,
      kernel: { phase: 'loading', progress: 0, restarts: 0 },
      selection: null,
      hover: null,
      showGrid: true,
      showAxes: true,
      gridMm: DEFAULT_GRID_MM,
      snap: true,
      datumVisible: allDatums(true),
      originExpanded: true,
      cursorMm: null,
      viewCommand: null,
      panels: { tree: !options.compact, inspector: !options.compact },
      settingsOpen: false,
      licencesOpen: false,

      select: (selection) => {
        // A hidden object cannot be picked in the view, so it cannot be selected either.
        if (!isVisible(selection)) return;
        if (!sameSelection(get().selection, selection)) set({ selection });
      },
      setHover: (hover) => {
        if (!sameSelection(get().hover, hover)) set({ hover });
      },

      startDraft: (type) => {
        const defaults = FEATURE_INFO[type].defaults;
        const params = { ...defaults, x: placementX(get().featureStatus, type === 'cylinder' ? defaults.radius : 0) };
        seq += 1;
        set({ draft: { id: seq, type, params }, activeTool: type, selection: null, settingsOpen: false, panels: { ...get().panels, inspector: true } });
      },
      setDraftParam: (key, mm) => {
        const draft = get().draft;
        if (!draft || !(key in FEATURE_INFO[draft.type].defaults)) return;
        set({ draft: { ...draft, params: { ...draft.params, [key]: mm } } });
      },
      cancelDraft: () => set({ draft: null, activeTool: 'select' }),
      commitDraft: () => {
        const { draft, features } = get();
        if (!draft) return { ok: false, error: 'Nothing is being created.' };
        if (features.length >= MAX_FEATURES) {
          return { ok: false, error: `This model already has ${MAX_FEATURES} features, the most KashForge handles for now.` };
        }
        const checked = validateParams(draft.type, draft.params);
        if (!checked.ok) return checked;
        const feature = { id: newFeatureId(), name: nextFeatureName(draft.type, features), visible: true, type: draft.type, params: checked.params } as Feature;
        set((s) => ({
          features: [...s.features, feature],
          featureStatus: { ...s.featureStatus, [feature.id]: { state: 'building' } },
          draft: null,
          activeTool: 'select',
          selection: { kind: 'feature', id: feature.id },
          fitPending: true,
        }));
        return { ok: true, id: feature.id };
      },

      updateFeatureParam: (id, key, mm) => {
        const feature = findFeature(id);
        if (!feature) return { ok: false, error: 'That feature no longer exists.' };
        const params = { ...(feature.params as Record<string, number>), [key]: mm };
        const checked = validateParams(feature.type, params);
        if (!checked.ok) return checked;
        const next = { ...feature, params: checked.params } as Feature;
        if (featureKey(next) !== featureKey(feature)) replaceFeature(next, true);
        return { ok: true, id };
      },
      renameFeature: (id, name) => {
        const feature = findFeature(id);
        const trimmed = name.trim();
        if (!feature) return { ok: false, error: 'That feature no longer exists.' };
        if (!trimmed) return { ok: false, error: 'A feature needs a name.' };
        if (trimmed.length > MAX_NAME_LENGTH) return { ok: false, error: `Names can be up to ${MAX_NAME_LENGTH} characters.` };
        if (trimmed !== feature.name) replaceFeature({ ...feature, name: trimmed }, false);
        return { ok: true, id };
      },
      setFeatureVisible: (id, visible) => {
        const feature = findFeature(id);
        if (!feature || feature.visible === visible) return;
        replaceFeature({ ...feature, visible }, false);
        if (!visible) {
          set((s) => ({
            selection: s.selection?.kind === 'feature' && s.selection.id === id ? null : s.selection,
            hover: s.hover?.kind === 'feature' && s.hover.id === id ? null : s.hover,
          }));
        }
      },
      removeFeature: (id) =>
        set((s) => {
          const featureStatus = { ...s.featureStatus };
          delete featureStatus[id];
          return {
            features: s.features.filter((f) => f.id !== id),
            featureStatus,
            selection: s.selection?.kind === 'feature' && s.selection.id === id ? null : s.selection,
            hover: s.hover?.kind === 'feature' && s.hover.id === id ? null : s.hover,
          };
        }),

      applyBuild: (results, removed, unchanged) =>
        set((s) => {
          const featureStatus = { ...s.featureStatus };
          for (const id of removed) delete featureStatus[id];
          const current = new Map(s.features.map((f) => [f.id, featureKey(f)]));
          for (const r of results) {
            // A result for a feature since deleted, or since changed again, is out of date.
            if (current.get(r.id) !== r.key) continue;
            featureStatus[r.id] =
              r.state === 'ok'
                ? { state: 'ok', key: r.key, volumeMm3: r.volumeMm3, areaMm2: r.areaMm2, bounds: r.bounds }
                : { state: 'error', key: r.key, code: r.code, message: r.message, lastOk: lastOkOf(featureStatus[r.id]) };
          }
          // The worker already holds these solids: bring back their last good result.
          for (const id of unchanged) {
            const status = featureStatus[id];
            const lastOk = lastOkOf(status);
            if (status && status.state !== 'ok' && lastOk && lastOk.key === current.get(id)) featureStatus[id] = lastOk;
          }
          return { featureStatus };
        }),
      clearFitPending: () => set({ fitPending: false }),
      setKernel: (kernel) => set({ kernel }),

      toggleGrid: () => set((s) => ({ showGrid: !s.showGrid })),
      toggleAxes: () => set((s) => ({ showAxes: !s.showAxes })),
      setGridMm: (mm) => {
        if (!isValidGridSpacing(mm)) return false;
        set({ gridMm: mm });
        return true;
      },
      setSnap: (snap) => set({ snap }),
      setDatumVisible: (id, visible) =>
        set((s) => ({
          datumVisible: { ...s.datumVisible, [id]: visible },
          selection: !visible && s.selection?.kind === 'datum' && s.selection.id === id ? null : s.selection,
          hover: !visible && s.hover?.kind === 'datum' && s.hover.id === id ? null : s.hover,
        })),
      setAllDatumsVisible: (visible) =>
        set((s) => ({
          datumVisible: allDatums(visible),
          selection: !visible && s.selection?.kind === 'datum' ? null : s.selection,
          hover: !visible && s.hover?.kind === 'datum' ? null : s.hover,
        })),
      setOriginExpanded: (originExpanded) => set({ originExpanded }),
      setCursor: (cursorMm) => {
        const prev = get().cursorMm;
        if (prev === cursorMm) return;
        if (prev && cursorMm && prev.x === cursorMm.x && prev.y === cursorMm.y) return;
        set({ cursorMm });
      },
      requestView: (command) => {
        seq += 1;
        set({ viewCommand: { ...command, seq } });
      },
      setPanel: (panel, open) => set((s) => ({ panels: { ...s.panels, [panel]: open } })),
      setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
      setLicencesOpen: (licencesOpen) => set({ licencesOpen }),
    };
  });
}

export type CadStore = ReturnType<typeof createCadStore>;
