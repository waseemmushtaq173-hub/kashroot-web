/**
 * Every toolbar tool, and the build phase it becomes usable in.
 *
 * A tool from a later phase is shown disabled with its phase number, never
 * as a button that pretends to work. Raise CURRENT_PHASE only when the
 * phase's tools are implemented and tested.
 */

export const CURRENT_PHASE = 6;

export type ToolId =
  | 'new'
  | 'open'
  | 'save'
  | 'export'
  | 'undo'
  | 'redo'
  | 'select'
  | 'sketch'
  | 'extrude'
  | 'revolve'
  | 'box'
  | 'cylinder'
  | 'chamber'
  | 'store'
  | 'union'
  | 'cut'
  | 'intersect'
  | 'shell'
  | 'fillet'
  | 'chamfer'
  | 'move'
  | 'measure'
  | 'fit'
  | 'grid'
  | 'axes'
  | 'settings';

export type ToolGroup = 'file' | 'edit' | 'create' | 'combine' | 'modify' | 'inspect' | 'view';

export interface ToolDef {
  id: ToolId;
  label: string;
  group: ToolGroup;
  /** The build phase that makes this tool work. */
  phase: number;
  /** What the tool does, shown as its tooltip. */
  hint: string;
  shortcut?: string;
  /** What the model must hold before the tool can run (shown solids, sketches, or bodies of either kind), and why, for its tooltip. */
  needs?: { kind: 'solid' | 'sketch' | 'body'; count: number; reason: string };
}

export const TOOL_GROUP_LABELS: Record<ToolGroup, string> = {
  file: 'File',
  edit: 'Edit',
  create: 'Create',
  combine: 'Combine',
  modify: 'Modify',
  inspect: 'Inspect',
  view: 'View',
};

export const TOOLS: readonly ToolDef[] = [
  { id: 'new', label: 'New', group: 'file', phase: 3, hint: 'Start a new, empty project. Undo brings the old one back.' },
  { id: 'open', label: 'Open', group: 'file', phase: 6, hint: 'Your saved projects, and every earlier version of each.' },
  { id: 'save', label: 'Save', group: 'file', phase: 6, hint: 'Save this project to your Kashroot account. Once saved, changes save themselves a few seconds after you make them.', shortcut: 'Ctrl+S' },
  { id: 'export', label: 'Export', group: 'file', phase: 6, hint: 'Download the project file, exact STEP solids, or an STL or GLB triangle mesh.' },
  { id: 'undo', label: 'Undo', group: 'edit', phase: 3, hint: 'Undo the last change.', shortcut: 'Ctrl+Z' },
  { id: 'redo', label: 'Redo', group: 'edit', phase: 3, hint: 'Redo the change you undid.', shortcut: 'Ctrl+Shift+Z' },
  { id: 'select', label: 'Select', group: 'edit', phase: 1, hint: 'Pick solids and planes in the view or the model tree.', shortcut: 'Esc clears' },
  { id: 'sketch', label: 'Sketch', group: 'create', phase: 4, hint: 'A rectangle (square or rounded corners), circle or polygon on a datum plane, sized by typed values.' },
  { id: 'extrude', label: 'Extrude', group: 'create', phase: 4, hint: 'Push a sketch into a solid.', needs: { kind: 'sketch', count: 1, reason: 'Needs a sketch.' } },
  { id: 'revolve', label: 'Revolve', group: 'create', phase: 4, hint: 'Spin a sketch round an axis into a solid.', needs: { kind: 'sketch', count: 1, reason: 'Needs a sketch.' } },
  { id: 'box', label: 'Box', group: 'create', phase: 2, hint: 'Add a box from length, width and height.' },
  { id: 'cylinder', label: 'Cylinder', group: 'create', phase: 2, hint: 'Add a cylinder from radius and height.' },
  { id: 'chamber', label: 'Chamber', group: 'create', phase: 5, hint: 'A cold-store chamber: insulated panels, a door, and stacks of bins laid out inside, with its floor area, volume and bin count worked out.' },
  { id: 'store', label: 'Cold store', group: 'create', phase: 5, hint: 'A building with a main door and chambers along the passage from it, each with its stacks of bins, arranged by the same rules as the booking site.' },
  { id: 'union', label: 'Union', group: 'combine', phase: 3, hint: 'Join solids into one.', needs: { kind: 'solid', count: 2, reason: 'Needs two solids.' } },
  { id: 'cut', label: 'Cut', group: 'combine', phase: 3, hint: 'Remove one solid from another, for example a door opening.', needs: { kind: 'solid', count: 2, reason: 'Needs two solids.' } },
  { id: 'intersect', label: 'Intersect', group: 'combine', phase: 3, hint: 'Keep only where solids overlap.', needs: { kind: 'solid', count: 2, reason: 'Needs two solids.' } },
  { id: 'shell', label: 'Shell', group: 'modify', phase: 3, hint: 'Hollow a solid into walls of a set thickness, closed or with one side open.', needs: { kind: 'solid', count: 1, reason: 'Needs a solid.' } },
  { id: 'fillet', label: 'Fillet', group: 'modify', phase: 4, hint: 'Round the edges of a solid: vertical corners, top or bottom edges, or all of them.', needs: { kind: 'solid', count: 1, reason: 'Needs a solid.' } },
  { id: 'chamfer', label: 'Chamfer', group: 'modify', phase: 4, hint: 'Bevel the edges of a solid at 45°: vertical corners, top or bottom edges, or all of them.', needs: { kind: 'solid', count: 1, reason: 'Needs a solid.' } },
  { id: 'move', label: 'Move', group: 'modify', phase: 3, hint: 'Move a solid and turn it about a vertical axis.', needs: { kind: 'solid', count: 1, reason: 'Needs a solid.' } },
  { id: 'measure', label: 'Measure', group: 'inspect', phase: 4, hint: 'The clearance between two bodies, measured on their exact shapes. Volume, area and size show for any selected body.', needs: { kind: 'body', count: 2, reason: 'Needs two bodies to measure between.' } },
  { id: 'fit', label: 'Fit view', group: 'view', phase: 1, hint: 'Frame everything in the view.', shortcut: 'F' },
  { id: 'grid', label: 'Grid', group: 'view', phase: 1, hint: 'Show or hide the floor grid.', shortcut: 'G' },
  { id: 'axes', label: 'Axes', group: 'view', phase: 1, hint: 'Show or hide the X, Y and Z axes at the origin.' },
  { id: 'settings', label: 'Settings', group: 'view', phase: 1, hint: 'Grid spacing, snapping and what the view shows.' },
];

/**
 * Tools of the current phase that are not built yet. They stay disabled, with
 * their phase, until their code and tests land; then they leave this list.
 */
export const NOT_BUILT_YET: ReadonlySet<ToolId> = new Set<ToolId>([]);

export function isToolAvailable(tool: ToolDef, phase: number = CURRENT_PHASE): boolean {
  return tool.phase < phase || (tool.phase === phase && !NOT_BUILT_YET.has(tool.id));
}

export function toolById(id: ToolId): ToolDef {
  const t = TOOLS.find((x) => x.id === id);
  if (!t) throw new Error(`Unknown tool: ${id}`);
  return t;
}
