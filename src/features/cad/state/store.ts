/**
 * Workspace state: the model (project name and features), its undo
 * history, what is selected, what the view shows, the geometry kernel's
 * status, and requests to move the camera.
 *
 * The features are the model. Meshes never live here: they are display
 * caches owned by the viewport (engine/meshCache.ts).
 *
 * Every change to the model goes through `commit`, which records the state
 * before it as one undo step, so Undo and Redo cover everything: adding,
 * editing, renaming, hiding and deleting.
 *
 * A vanilla Zustand store (no React import), created once per workspace by
 * CadStoreProvider, so tests can drive it directly.
 */
import { createStore } from 'zustand/vanilla';

import { DATUM_PLANES, type DatumId } from '@/features/cad/datums';
import { DEFAULT_PROJECT_NAME, MAX_PROJECT_NAME, createDocument, type CadDocument } from '@/features/cad/documents/document';
import {
  FEATURE_INFO,
  FeatureSchema,
  MAX_FEATURES,
  MAX_NAME_LENGTH,
  featureKey,
  featureLabel,
  newFeatureId,
  nextFeatureName,
  validateParams,
  type Feature,
  type FeatureType,
  type ParamRecord,
  type ParamValue,
  type SketchParams,
  type SketchProfile,
} from '@/features/cad/documents/features';
import { switchStorage, type ChamberParams, type Storage } from '@/features/cad/documents/chamber';
import { convertProfile } from '@/features/cad/documents/sketch';
import { bodyIds, bodyKind, consumersOf, downstreamOf, shownBodyIds, validateGraph } from '@/features/cad/documents/graph';
import type { KernelStatus } from '@/features/cad/engine/KernelClient';
import type { Bounds, KernelErrorCode, MeasureOutcome } from '@/features/cad/engine/protocol';
import type { Failure } from '@/features/cad/persistence/projects';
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

/** What a build reports per feature, without the mesh. */
export type BuildSummary =
  | { id: string; key: string; state: 'ok'; volumeMm3: number; areaMm2: number; bounds: Bounds }
  | { id: string; key: string; state: 'error'; code: KernelErrorCode; message: string };

export interface Draft {
  /** New for every draft started, so its form starts clean. */
  id: number;
  type: FeatureType;
  params: ParamRecord;
}

/** The model as it was before one change. `label` names that change, for "Undo Add Box 1". */
export interface HistoryEntry {
  label: string;
  features: Feature[];
  projectName: string;
}

/** Undo steps kept. Each holds a reference to the feature list, not a copy, so this is cheap. */
export const HISTORY_LIMIT = 200;

/** The project as saved in the person's account (persistence/projects.ts). */
export interface CloudState {
  /** The saved project this workspace holds; null until it is first saved or opened. */
  id: string | null;
  revision: number | null;
  /** The model as last saved or opened (modelKey), to tell unsaved changes. */
  savedKey: string | null;
  phase: 'idle' | 'saving' | 'saved' | 'error';
  /** Why the last save or open did not happen, in words; a stale save stops autosaving until the project is opened again or saved as new. */
  failure: Failure | null;
  savedAt: string | null;
  /** The label for the next save, such as "Restored revision 3". */
  nextLabel: string | null;
}

export const BLANK_CLOUD: CloudState = { id: null, revision: null, savedKey: null, phase: 'idle', failure: null, savedAt: null, nextLabel: null };

/** Everything a save writes: the project name and every feature as it is. Equal keys mean nothing to save. */
export function modelKey(s: Pick<CadState, 'projectName' | 'features'>): string {
  return JSON.stringify([s.projectName, s.features]);
}

/** The model has changes the account does not have yet: never saved with something in it, or changed since. */
export function hasUnsavedChanges(s: Pick<CadState, 'projectName' | 'features' | 'cloud'>): boolean {
  if (s.cloud.savedKey === null) return s.features.length > 0;
  return modelKey(s) !== s.cloud.savedKey;
}

/** The Measure tool: two bodies, and the kernel's latest answer for them. */
export interface MeasureState {
  /** Feature ids of the two bodies; '' while one is not picked. */
  a: string;
  b: string;
  /** Which of the two a click on a body fills next. */
  next: 'a' | 'b';
  /** The latest answer for these two bodies as they are now; null while measuring. */
  outcome: MeasureOutcome | null;
}

/**
 * What the Measure tool should ask the kernel now: two different bodies
 * that are shown and built, with the keys of their current shapes. Null
 * while there is nothing to measure yet.
 */
export function measureQuery(s: Pick<CadState, 'measure' | 'features' | 'featureStatus'>): { a: string; b: string; keyA: string; keyB: string } | null {
  const m = s.measure;
  if (!m || !m.a || !m.b || m.a === m.b) return null;
  const shown = shownBodyIds(s.features);
  if (!shown.includes(m.a) || !shown.includes(m.b)) return null;
  const sa = s.featureStatus[m.a];
  const sb = s.featureStatus[m.b];
  if (sa?.state !== 'ok' || sb?.state !== 'ok') return null;
  return { a: m.a, b: m.b, keyA: sa.key, keyB: sb.key };
}

/**
 * The Measure tool's answer if it is for the two bodies as they are now,
 * else null (still measuring). Returns the stored object itself, so it is
 * safe as a store selector.
 */
export function currentMeasureOutcome(s: Pick<CadState, 'measure' | 'features' | 'featureStatus'>): MeasureOutcome | null {
  const outcome = s.measure?.outcome;
  if (!outcome) return null;
  if (!outcome.ok) return outcome;
  const q = measureQuery(s);
  return q && q.a === outcome.a && q.b === outcome.b && q.keyA === outcome.keyA && q.keyB === outcome.keyB ? outcome : null;
}

export type ActionResult = { ok: true; id: string } | { ok: false; error: string };

export interface CadState {
  activeTool: ToolId;
  projectName: string;
  createdAt: string;
  features: Feature[];
  featureStatus: Record<string, FeatureStatus>;
  past: HistoryEntry[];
  future: HistoryEntry[];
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
  /** Open while the Measure tool is in use. */
  measure: MeasureState | null;
  /** Chambers' panels drawn see-through, so the stacks inside show. */
  seeThrough: boolean;
  cloud: CloudState;
  settingsOpen: boolean;
  licencesOpen: boolean;
  projectsOpen: boolean;
  exportOpen: boolean;

  select: (selection: Selection) => void;
  setHover: (selection: Selection) => void;
  startDraft: (type: FeatureType, preset?: ParamRecord) => void;
  setDraftParam: (key: string, value: ParamValue) => void;
  cancelDraft: () => void;
  commitDraft: () => ActionResult;
  updateFeatureParam: (id: string, key: string, value: ParamValue) => ActionResult;
  renameFeature: (id: string, name: string) => ActionResult;
  setFeatureVisible: (id: string, visible: boolean) => void;
  removeFeature: (id: string) => ActionResult;
  renameProject: (name: string) => ActionResult;
  newProject: () => void;
  undo: () => void;
  redo: () => void;
  loadDocument: (doc: CadDocument) => void;
  toDocument: (now?: Date) => CadDocument;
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
  setProjectsOpen: (open: boolean) => void;
  setExportOpen: (open: boolean) => void;
  startMeasure: () => void;
  setMeasurePick: (slot: 'a' | 'b', id: string) => void;
  /** Keeps an answer only if it is for the two bodies picked now, as they are now. */
  setMeasureOutcome: (outcome: MeasureOutcome) => void;
  closeMeasure: () => void;
  setSeeThrough: (on: boolean) => void;
  setCloud: (patch: Partial<CloudState>) => void;
}

export function sameSelection(a: Selection, b: Selection): boolean {
  if (a === null || b === null) return a === b;
  return a.kind === b.kind && a.id === b.id;
}

function lastOkOf(status: FeatureStatus | undefined): OkStatus | undefined {
  if (!status) return undefined;
  return status.state === 'ok' ? status : status.lastOk;
}

const allDatums = (visible: boolean) =>
  Object.fromEntries(DATUM_PLANES.map((d) => [d.id, visible])) as Record<DatumId, boolean>;

/** Gap left between a new feature and the right-hand end of the model. */
const PLACEMENT_GAP_MM = 500;

/**
 * Where a new feature goes: at the origin in an empty model, else just past
 * the model's +X end. `reachBackMm` is how far the new shape extends behind
 * its own X position: 0 for a box (placed by its corner), the radius for a
 * cylinder (placed by its centre), so the gap is kept either way. Only the
 * listed features count, when a list is given (the model's bodies).
 */
export function placementX(statuses: Record<string, FeatureStatus>, reachBackMm = 0, only?: ReadonlySet<string>): number {
  let right = -Infinity;
  for (const [id, s] of Object.entries(statuses)) {
    if (only && !only.has(id)) continue;
    const ok = lastOkOf(s);
    if (ok) right = Math.max(right, ok.bounds.max[0]);
  }
  return Number.isFinite(right) ? Math.ceil((right + PLACEMENT_GAP_MM + reachBackMm) / 100) * 100 : 0;
}

/**
 * Statuses after the feature list changes: features whose parameters changed,
 * new features, and everything built from them are rebuilding; features that
 * are gone lose their status; the rest keep theirs.
 */
export function statusesAfterChange(prev: readonly Feature[], next: readonly Feature[], statuses: Record<string, FeatureStatus>): Record<string, FeatureStatus> {
  const prevKeys = new Map(prev.map((f) => [f.id, featureKey(f)]));
  const changed = new Set<string>();
  for (const f of next) if (prevKeys.get(f.id) !== featureKey(f)) changed.add(f.id);
  for (const id of [...changed]) for (const d of downstreamOf(next, id)) changed.add(d);
  const out: Record<string, FeatureStatus> = {};
  for (const f of next) {
    const st = statuses[f.id];
    if (changed.has(f.id)) out[f.id] = { state: 'building', lastOk: lastOkOf(st) };
    else if (st) out[f.id] = st;
  }
  return out;
}

export interface CadStoreOptions {
  /** Start with the side panels closed (small screens). */
  compact?: boolean;
}

export function createCadStore(options: CadStoreOptions = {}) {
  let seq = 0;
  return createStore<CadState>()((set, get) => {
    const findFeature = (id: string) => get().features.find((f) => f.id === id);

    /** Bodies are features no one uses as an input: the solids you see and can pick in the view. */
    const isPickable = (features: readonly Feature[], selection: Selection, datums: Record<DatumId, boolean>): boolean => {
      if (selection === null) return true;
      if (selection.kind === 'datum') return datums[selection.id];
      const feature = features.find((f) => f.id === selection.id);
      if (!feature) return false;
      // Inputs of an operation stay selectable from the tree, to edit them.
      return consumersOf(features).has(feature.id) || feature.visible;
    };

    const tidySelection = (features: readonly Feature[], s: CadState) => ({
      selection: isPickable(features, s.selection, s.datumVisible) ? s.selection : null,
      hover: isPickable(features, s.hover, s.datumVisible) ? s.hover : null,
    });

    /** Record one undoable change to the model. `extra` is applied last, so it can set the selection. */
    const commit = (label: string, next: { features?: Feature[]; projectName?: string }, extra: Partial<CadState> = {}) =>
      set((s) => {
        const features = next.features ?? s.features;
        return {
          past: [...s.past, { label, features: s.features, projectName: s.projectName }].slice(-HISTORY_LIMIT),
          future: [],
          features,
          projectName: next.projectName ?? s.projectName,
          featureStatus: features === s.features ? s.featureStatus : statusesAfterChange(s.features, features, s.featureStatus),
          ...tidySelection(features, s),
          ...extra,
        };
      });

    const restore = (entry: HistoryEntry, s: CadState) => ({
      features: entry.features,
      projectName: entry.projectName,
      featureStatus: statusesAfterChange(s.features, entry.features, s.featureStatus),
      draft: null,
      // Undo and redo keep the Measure tool open: it re-measures the restored shapes.
      activeTool: (s.measure ? 'measure' : 'select') as ToolId,
      ...tidySelection(entry.features, s),
    });

    /** Bodies that are shown, of one kind: sketches (for Extrude and Revolve) or solids (for everything else). */
    const visibleBodies = (kind: 'sketch' | 'solid') => {
      const { features } = get();
      return bodyIds(features).filter((id) => {
        const f = features.find((x) => x.id === id);
        return f?.visible && bodyKind(f) === kind;
      });
    };

    return {
      activeTool: 'select',
      projectName: DEFAULT_PROJECT_NAME,
      createdAt: new Date().toISOString(),
      features: [],
      featureStatus: {},
      past: [],
      future: [],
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
      measure: null,
      seeThrough: true,
      cloud: BLANK_CLOUD,
      settingsOpen: false,
      licencesOpen: false,
      projectsOpen: false,
      exportOpen: false,

      select: (selection) => {
        const s = get();
        if (!isPickable(s.features, selection, s.datumVisible)) return;
        // While measuring, a body that is picked also fills the next of the two picks.
        const m = s.measure;
        if (m && selection?.kind === 'feature' && shownBodyIds(s.features).includes(selection.id)) {
          const other = m.next === 'a' ? m.b : m.a;
          if (selection.id !== other) set({ measure: { ...m, [m.next]: selection.id, next: m.next === 'a' ? 'b' : 'a', outcome: null } });
        }
        if (!sameSelection(s.selection, selection)) set({ selection });
      },
      setHover: (hover) => {
        if (!sameSelection(get().hover, hover)) set({ hover });
      },

      startDraft: (type, preset = {}) => {
        const s = get();
        const info = FEATURE_INFO[type];
        let params: ParamRecord = { ...info.defaults };
        if (type === 'box' || type === 'cylinder' || type === 'chamber' || type === 'store') {
          const bodies = new Set(bodyIds(s.features));
          params.x = placementX(s.featureStatus, type === 'cylinder' ? Number(info.defaults.radius) : 0, bodies);
        } else if (type === 'sketch') {
          params.u = placementX(s.featureStatus, 0, new Set(bodyIds(s.features)));
        } else {
          // Start from the selected body when there is one, else the most recent.
          const bodies = visibleBodies(type === 'extrude' || type === 'revolve' ? 'sketch' : 'solid');
          const selected = s.selection?.kind === 'feature' && bodies.includes(s.selection.id) ? s.selection.id : undefined;
          params.target = selected ?? bodies[bodies.length - 1] ?? '';
        }
        params = { ...params, ...preset };
        seq += 1;
        set({ measure: null, draft: { id: seq, type, params }, activeTool: type === 'boolean' ? (params.op as ToolId) : type === 'transform' ? 'move' : (type as ToolId), settingsOpen: false, panels: { ...s.panels, inspector: true } });
      },
      setDraftParam: (key, value) => {
        const draft = get().draft;
        if (!draft) return;
        // A sketch takes only the settings of its current outline kind: a circle has no width.
        const known = key in draft.params || (draft.type !== 'sketch' && key in FEATURE_INFO[draft.type].defaults);
        if (!known) return;
        if ((draft.type === 'chamber' || draft.type === 'store') && key === 'storage') {
          // Another kind of storage: its example unit sizes come with it; the room, door and spacing stay.
          set({ draft: { ...draft, params: switchStorage(draft.params as unknown as ChamberParams, value as Storage) as unknown as ParamRecord } });
          return;
        }
        if (draft.type === 'sketch' && key === 'profile') {
          // Another kind of outline: keep the plane, and the size and place as closely as possible.
          const params = convertProfile(draft.params as SketchParams, value as SketchProfile) as unknown as ParamRecord;
          set({ draft: { ...draft, params } });
          return;
        }
        let params = { ...draft.params, [key]: value };
        // A solid cannot be both the target and a tool.
        if (draft.type === 'boolean' && key === 'target') params = { ...params, tools: (params.tools as string[]).filter((t) => t !== value) };
        const activeTool = draft.type === 'boolean' && key === 'op' ? (value as ToolId) : get().activeTool;
        set({ draft: { ...draft, params }, activeTool });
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
        const parsed = FeatureSchema.safeParse({
          id: newFeatureId(),
          name: nextFeatureName(featureLabel({ type: draft.type, params: checked.params }), features),
          visible: true,
          type: draft.type,
          params: checked.params,
        });
        if (!parsed.success) return { ok: false, error: 'These settings are not valid.' };
        const feature = parsed.data;
        const next = [...features, feature];
        const graph = validateGraph(next);
        if (!graph.ok) return graph;
        commit(`Add ${feature.name}`, { features: next }, {
          draft: null,
          activeTool: 'select',
          selection: { kind: 'feature', id: feature.id },
          fitPending: feature.type === 'box' || feature.type === 'cylinder' || feature.type === 'chamber' || feature.type === 'store',
        });
        return { ok: true, id: feature.id };
      },

      updateFeatureParam: (id, key, value) => {
        const { features } = get();
        const feature = features.find((f) => f.id === id);
        if (!feature) return { ok: false, error: 'That feature no longer exists.' };
        const next0 =
          feature.type === 'sketch' && key === 'profile'
            ? (convertProfile(feature.params, value as SketchProfile) as unknown as ParamRecord)
            : (feature.type === 'chamber' || feature.type === 'store') && key === 'storage'
              ? (switchStorage(feature.params as ChamberParams, value as Storage) as unknown as ParamRecord)
              : { ...(feature.params as ParamRecord), [key]: value };
        const checked = validateParams(feature.type, next0);
        if (!checked.ok) return checked;
        const parsed = FeatureSchema.safeParse({ ...feature, params: checked.params });
        if (!parsed.success) return { ok: false, error: 'These settings are not valid.' };
        if (featureKey(parsed.data) === featureKey(feature)) return { ok: true, id };
        const next = features.map((f) => (f.id === id ? parsed.data : f));
        const graph = validateGraph(next);
        if (!graph.ok) return graph;
        commit(`Change ${feature.name}`, { features: next });
        return { ok: true, id };
      },
      renameFeature: (id, name) => {
        const feature = findFeature(id);
        const trimmed = name.trim();
        if (!feature) return { ok: false, error: 'That feature no longer exists.' };
        if (!trimmed) return { ok: false, error: 'A feature needs a name.' };
        if (trimmed.length > MAX_NAME_LENGTH) return { ok: false, error: `Names can be up to ${MAX_NAME_LENGTH} characters.` };
        if (trimmed !== feature.name) {
          commit(`Rename ${feature.name}`, { features: get().features.map((f) => (f.id === id ? { ...f, name: trimmed } : f)) });
        }
        return { ok: true, id };
      },
      setFeatureVisible: (id, visible) => {
        const feature = findFeature(id);
        if (!feature || feature.visible === visible) return;
        commit(`${visible ? 'Show' : 'Hide'} ${feature.name}`, { features: get().features.map((f) => (f.id === id ? { ...f, visible } : f)) });
      },
      removeFeature: (id) => {
        const { features } = get();
        const feature = features.find((f) => f.id === id);
        if (!feature) return { ok: false, error: 'That feature no longer exists.' };
        const consumer = consumersOf(features).get(id);
        if (consumer) {
          const by = features.find((f) => f.id === consumer)?.name ?? 'another feature';
          return { ok: false, error: `${feature.name} is part of ${by}. Delete ${by} first.` };
        }
        // Deleting an operation gives its inputs back as separate solids.
        commit(`Delete ${feature.name}`, { features: features.filter((f) => f.id !== id) });
        return { ok: true, id };
      },
      renameProject: (name) => {
        const trimmed = name.trim();
        if (!trimmed) return { ok: false, error: 'A project needs a name.' };
        if (trimmed.length > MAX_PROJECT_NAME) return { ok: false, error: `Project names can be up to ${MAX_PROJECT_NAME} characters.` };
        if (trimmed !== get().projectName) commit('Rename project', { projectName: trimmed });
        return { ok: true, id: 'project' };
      },
      newProject: () => {
        const s = get();
        if (s.features.length === 0 && s.projectName === DEFAULT_PROJECT_NAME) return;
        // A new project is not the saved one: the next save makes a new project (undo brings the old model back, still unsaved).
        commit('New project', { features: [], projectName: DEFAULT_PROJECT_NAME }, { draft: null, measure: null, activeTool: 'select', selection: null, cloud: BLANK_CLOUD });
      },
      undo: () =>
        set((s) => {
          const entry = s.past[s.past.length - 1];
          if (!entry) return {};
          return {
            past: s.past.slice(0, -1),
            future: [{ label: entry.label, features: s.features, projectName: s.projectName }, ...s.future],
            ...restore(entry, s),
          };
        }),
      redo: () =>
        set((s) => {
          const entry = s.future[0];
          if (!entry) return {};
          return {
            future: s.future.slice(1),
            past: [...s.past, { label: entry.label, features: s.features, projectName: s.projectName }].slice(-HISTORY_LIMIT),
            ...restore(entry, s),
          };
        }),
      loadDocument: (doc) =>
        set((s) => ({
          projectName: doc.name,
          createdAt: doc.createdAt,
          features: doc.features,
          featureStatus: statusesAfterChange([], doc.features, {}),
          past: [],
          future: [],
          draft: null,
          measure: null,
          activeTool: 'select',
          selection: null,
          hover: null,
          fitPending: doc.features.length > 0,
          panels: s.panels,
        })),
      toDocument: (now = new Date()) => {
        const s = get();
        return { ...createDocument(s.projectName, s.features, now), createdAt: s.createdAt };
      },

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
      setProjectsOpen: (projectsOpen) => set({ projectsOpen }),
      setExportOpen: (exportOpen) => set({ exportOpen }),

      startMeasure: () => {
        const s = get();
        const shown = shownBodyIds(s.features);
        // Start from the selected body and the newest other one; the first click in the view picks again from A.
        const selected = s.selection?.kind === 'feature' && shown.includes(s.selection.id) ? s.selection.id : '';
        const a = selected || (shown.length >= 2 ? shown[shown.length - 2] : (shown[0] ?? ''));
        const b = [...shown].reverse().find((id) => id !== a) ?? '';
        set({ measure: { a, b, next: 'a', outcome: null }, draft: null, activeTool: 'measure', settingsOpen: false, panels: { ...s.panels, inspector: true } });
      },
      setMeasurePick: (slot, id) => {
        const m = get().measure;
        if (!m || m[slot] === id) return;
        set({ measure: { ...m, [slot]: id, outcome: null } });
      },
      setMeasureOutcome: (outcome) => {
        const s = get();
        const m = s.measure;
        if (!m || m.a !== outcome.a || m.b !== outcome.b) return;
        if (outcome.ok) {
          const q = measureQuery(s);
          // An answer for shapes that have since changed is dropped; the new shapes are being measured.
          if (!q || q.keyA !== outcome.keyA || q.keyB !== outcome.keyB) return;
        }
        set({ measure: { ...m, outcome } });
      },
      closeMeasure: () => {
        if (get().measure) set({ measure: null, activeTool: 'select' });
      },
      setSeeThrough: (seeThrough) => set({ seeThrough }),
      setCloud: (patch) => set((s) => ({ cloud: { ...s.cloud, ...patch } })),
    };
  });
}

export type CadStore = ReturnType<typeof createCadStore>;
