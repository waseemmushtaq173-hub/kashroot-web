# KashForge: architecture

KashForge is Kashroot's browser CAD workspace for agricultural engineering, starting with apple cold stores. It lives at `/studio/cad`, beside the older `/studio` designer. The older designer is unchanged except for a link card that points here.

## Three rules

1. **The features are the model.** Everything on screen can be rebuilt from them: each feature's type, parameters and the features it is built from. Meshes are display caches and are never saved as the model.
2. **OpenCASCADE runs only in a Web Worker.** Heavy geometry never freezes the screen, and a worker crash loses no work: a new worker rebuilds from the features.
3. **Three.js only draws.** Volumes, areas and exports come from the exact solids, never from triangles.

## Where code runs

| Place | Holds |
| --- | --- |
| Browser main thread | Workspace UI, Zustand store with the features, `KernelClient`, mesh cache, Three.js viewport |
| Geometry worker | Replicad, OpenCASCADE (WASM), the feature evaluator, validity checks, measurement and tessellation |
| Supabase | Existing sign-in; `cad_projects` and `cad_versions` tables (phase 6); later a private `cad-exports` bucket |

`kashroot-api` is not in the CAD path. kashroot-web does not call it, and it has its own sign-in and database.

## A change, end to end

1. A value typed in the properties panel is parsed and checked (`LengthInput`, `parseLength`), then checked again against the feature schema (`documents/features.ts`) before the store accepts it.
2. The store marks the feature `building`, keeping its last good result (`lastOk`).
3. `KernelProvider` sends the feature list to `KernelClient`. If a build is already running, only the newest list waits.
4. In the worker, `Evaluator` rebuilds only features whose geometry key changed. It checks each solid with OCCT's `BRepCheck_Analyzer`, measures volume and area, and tessellates with tolerances that scale with the part.
5. Triangle buffers go back by transfer, not copy. `MeshCache` turns them into three.js geometries, and the store records each feature's status.
6. A failure becomes an error result with a readable message, for example "OpenCASCADE could not build this shape (Standard_ConstructionError)". The last good solid stays on screen.

## Operations and the dependency graph

Primitives (box, cylinder) make a solid from numbers. A **sketch** is a flat outline on a datum plane (rectangle with square or rounded corners, circle, or polygon of 3 to 64 corners), placed at an offset along the plane's normal and sized in the plane's own U and V directions. It is a face, not a solid: it has an area and no volume, and only Extrude and Revolve take it. Operations make a solid from earlier features:

| Operation | OCCT algorithm | Notes |
| --- | --- | --- |
| Extrude | `BRepPrimAPI_MakePrism` | Along the plane's normal, its reverse, or both ways centred on the sketch. The XZ plane's normal is −Y, as in Replicad. |
| Revolve | `BRepPrimAPI_MakeRevol` | About the plane's U or V axis through its origin, 1° to 360°. An outline that crosses the axis is refused with a message before OCCT is asked, since OCCT fails on it without saying why. |
| Union, Cut, Intersect | `BRepAlgoAPI_Fuse`, `Cut`, `Common` | One target and up to 20 tools. OCCT's clean-up merges coplanar faces. An empty result says why ("Nothing is left", "do not overlap"). |
| Shell, closed | `BRepOffsetAPI_MakeOffsetShape`, then Cut | The solid minus an inward offset of itself: walls, floor and roof. OCCT's thick-solid call with no face removed returns only the inner solid, so it is not used here. |
| Shell, one side open | `BRepOffsetAPI_MakeThickSolid` | Removes the flat face on that side. Walls grow inward and the outer size stays. A wall too thick for the solid is refused with a message first. |
| Fillet, Chamfer | `BRepFilletAPI_MakeFillet`, `BRepFilletAPI_MakeChamfer` | On edges named by a rule (vertical, horizontal, round the top, round the bottom, or all) rather than picked edges, so the choice still holds after the solid is edited. Seams, such as the line down a cylinder's side, are never included. Outside corners lose material and inside corners gain it. A size too big for the edges either fails in OCCT or comes back as an invalid solid; both give one message, and a result larger than its input is refused too. |
| Move | `BRepBuilderAPI_Transform` | Turns about a vertical line through the footprint centre, then shifts. Works on a clone, because Replicad's translate and rotate free the shape they are called on. |

`documents/graph.ts` holds three rules: inputs come earlier in the feature list, so loops are impossible; each feature is the input of at most one operation; and an input has the right kind (Extrude and Revolve take a sketch, everything else takes solids). Features that are no one's input are the **bodies**, drawn and picked in the view: solids shaded, free sketches as see-through outlines. The inputs of an operation stay selectable in the tree; when selected, one is drawn as a see-through ghost, and editing it rebuilds everything built from it. A feature that is part of an operation cannot be deleted on its own.

**Chamber** (phase 5) is a whole cold-store room as one feature. The worker builds only its insulated panels as a solid: the outline less the room less the door opening, so OpenCASCADE measures the panel volume exactly. What stands inside (the stacks of bins, the walkway, the cooling units on the back wall) is laid out in the page by `lib/coldLayout.ts`'s `planChamber`, the same rules the owner wizard and the booking site's chamber maps use, and drawn as copies of one bin (whole stacks past 20,000 bins). `modules/coldstore/layout.ts` is the only place that converts between KashForge's millimetres and coldLayout's metres. The figures (floor area, volume, stacks, bins, share of the room, panels) each show how they are worked out. Tonnes appear only from the kg per bin the designer enters; refrigeration load and cooling performance are not estimated. Every starting value is an example to replace. Operations never take a chamber: it is changed only in its own panel.

A chamber stores either **bins or crates stacked on the floor** (each is its own base) or **apple cartons on racked places**, as the booking site does: its 3D twin draws steel racking only for loose cartons. For cartons, coldLayout gets the carton as its box and the place (a rack bay's base) as its base, and counts cartons a layer turned whichever way fits more; `cartonGrid` lays them out by that same rule, and the view draws a post at each corner of a place and rails at every layer, like the twin. Changing what is stored brings that kind's example sizes; the room, door and spacing stay.

**Cold store** (phase 5) is a building and its chambers as one feature: insulated walls and a roof (open to the ground) with a main door in the front wall, and a number of identical chambers. Where the chambers stand is `lib/coldStore.ts`'s `arrangeStore`, the owner wizard's and booking site's rules: along the passage from the main door, on both sides (1 left, 2 right, …), on one side, or an L-bank (four on the left, the rest along the far wall), each against the last, with the floor in front of every chamber door kept clear. `documents/store.ts` turns each chamber so its door faces the passage and places it; the worker builds the building and every chamber's panels as one compound, and the page draws each chamber's contents with the same turn and offset. arrangeStore's messages name the wizard's screens, so KashForge words its own from where each chamber ended up. Chambers that do not fit are drawn, named, and left out of the totals.

**Measure** is a query, not a feature: it never changes the model or the undo history. Pick two shown bodies (click them in the view, or choose them in the panel) and the worker measures the shortest distance between their exact shapes with `BRepExtrema_DistShapeShape`, returning the two closest points. At zero distance it tells touching, overlapping and one-inside-the-other apart by the volume the two solids share (`BRepAlgoAPI_Common`). `KernelClient` sends a measurement only when no build is running or waiting, and each answer carries the keys of the shapes measured; the workspace shows it only while those are still the shapes on screen, and measures again when either body changes.

The evaluator's cache key for a feature is its own parameters plus its inputs' keys, so an edit rebuilds exactly the features downstream of it. A feature whose input failed reports which input, instead of using stale geometry. Hollow a solid before cutting openings in it: OCCT's offset fails on a solid that already has a door cut through a wall, and the message says so.

## Undo history

Every change to the model goes through the store's `commit`: adding, editing, renaming, hiding, deleting, renaming the project and New project. Each records the model as it was, as one labelled step ("Undo Add Box 1"). Feature lists are replaced, never mutated, so a step holds a reference, not a copy. The last 200 steps are kept. Ctrl/⌘+Z undoes; Ctrl/⌘+Shift+Z and Ctrl+Y redo. Inside a text field the browser's own text undo applies.

## Saving to the account

Projects are saved to the person's Kashroot account in Supabase (`supabase/migrations/20261203000000_kashforge_projects.sql`, also appended to `supabase/RUN_THIS_ONCE.sql`): `cad_projects` holds each project's latest file and revision, `cad_versions` every save. Row-level security lets a person read only their own rows; nobody writes the tables directly. `kr_cad_save` saves the project and adds its version in one step, and refuses a save made from an older revision (another tab or device saved since), so work is never written over; `kr_cad_delete` deletes a project with its versions. A file must be a KashForge project of at most 2 MB; a person keeps at most 200 projects and a project 200 versions (the oldest autosaves go first). `supabase/tests/99i_kashforge_projects.sql` checks these rules, and the repository's IDOR sweep covers both tables.

In the app, `persistence/projects.ts` talks to those tables and functions through a small backend interface and turns every refusal into words; `persistence/CloudProvider.tsx` saves on Save or Ctrl+S, autosaves four seconds after a change once the project is in the account, opens a project (also from `?project=` in the address) and its earlier versions (saved on top as "Restored revision N", never instead), and asks before leaving with unsaved changes. Signed out, or on a copy of the site with no database, Save says so and nothing in the tab is lost.

**Before saving works on the live site:** run the migration (or the updated `RUN_THIS_ONCE.sql`) in Supabase. Until then KashForge says saving is not set up yet.

## Not losing work

- **A copy on this device** (`persistence/localCopy.ts`): a second after each change, while there are changes the account does not have, the model is written to this browser's storage, and on closing or reloading the tab. Cleared once the account has everything. On the next visit it is offered back ("Restore it" or "Discard it"); while it is offered it is not written over. Storage that is missing, full or refused (private windows) is guarded: keeping no copy never stops the work.
- **When something breaks** (`components/WorkspaceErrorBoundary.tsx`): an error anywhere in the workspace shows a screen that keeps the copy on this device at once and offers the project file as a download, instead of a blank page. The model is still in memory, so nothing is lost.
- **Bad input**: `tests/cad-fuzz.spec.ts` breaks thousands of project files (keys missing, values of the wrong kind or size, duplicate ids, references to nothing or to later features, cut-off files, other versions): opening one never throws, and whatever opens obeys every rule. `tests/cad-kernel-fuzz.spec.ts` builds random models on the real kernel: every feature is a measured shape or a failure in words, and measuring and STEP export never throw.

## Exports

Export downloads files made in the page; nothing is uploaded. Hidden bodies and ones that failed to build are left out.

| File | What it is | Made by |
| --- | --- | --- |
| `.kashforge.json` | The whole model, exactly: every feature and value. Opens again in KashForge (Open → "Open a project file from this device"), as a new, unsaved project. | `serializeDocument` |
| `.step` | Exact solids (AP214, millimetres), each body named. Chambers and stores give their panels; bins, racking and cooling units are drawn, not modelled, so they are not in it. Tested by reading it back with OpenCASCADE's STEP reader: the same volume, to a part in a billion. | OCCT `STEPCAFControl_Writer` in the worker, queued behind builds like Measure |
| `.stl` | A binary triangle mesh of the solids, millimetres. Not exact CAD data. | `exporters/stl.ts` from the view's meshes |
| `.glb` | A triangle mesh of what the view shows, with colours, bins and racking, in metres with Y up. Not exact CAD data. | three.js `GLTFExporter` |

## Project file

`documents/document.ts` defines the native file: `format: "kashforge"`, `schemaVersion: 1`, the project name, units (`mm`), up axis (`Z`), timestamps and the feature list. Each feature has an id, name, visibility, an optional material reference, its type and its parameters. Loading parses the JSON, refuses other formats and newer schema versions with a reason, runs `MIGRATIONS` step by step for older ones, checks everything against the schema, and checks the dependency graph. Saving it to an account and opening it are phase 6. The format and the load path are built and tested now.

## OpenCASCADE in the browser

- **Packages:** `replicad` 1.2.1 (MIT) and `replicad-opencascadejs` 1.2.1 (LGPL-2.1, OCCT 8.0, single-threaded build), both pinned to exact versions because the API and the WASM build must match.
- **Delivery:** Turbopack picks up the loader's own `new URL("replicad_single.wasm", import.meta.url)` and emits the file under `/_next/static/media/` with a content hash and immutable caching. There is no copy step. The site's service worker caches `/_next/static/` files cache-first, so after the first visit the 23 MB kernel (7.2 MB compressed) loads from the device.
- **Progress:** the worker counts the WASM download through a temporary `fetch` wrapper and reports progress to the status bar.
- **Security policy:** a worker runs under the policy sent with its own script, not the page's. Turbopack starts every worker from a `turbopack-worker-*.js` bootstrap. `next.config.ts` gives only those files `WORKER_CSP`, which allows `'unsafe-eval'` (embind builds its wrappers with `new Function`) and `'wasm-unsafe-eval'`. Pages keep the strict policy unchanged. A browser test checks both policies.
- **Failures:** `KernelClient` restarts the worker after a crash, a build taking over 30 s, or a download stalled for 90 s. It does this up to twice, then reports the failure with a Retry button.
- **Licence:** the workspace's Licences dialog names OCCT, its LGPL 2.1 text and exception (`public/licenses/`), the exact source (replicad v1.2.1, commit `5e4ad9b`), and the separately loaded WASM file, which users may replace.

## Conventions

- **Units:** every length is a number of millimetres (`Millimetres` in `types/units.ts`). Volumes show in m³, L or cm³; areas in m² or cm².
- **Axes:** Z is up, as in OpenCASCADE. The XY plane is the floor. One scene unit is 1 mm.
- **Datum planes:** XY, XZ and YZ match Replicad's named planes exactly. A plane's Y axis is normal × X. In a sketch, U and V are those X and Y axes: on XY they are world X and Y, on XZ world X and Z, on YZ world Y and Z.
- **Chambers:** placed by the outer front-left-bottom corner. The door wall faces −Y; the length runs from the door along +Y and the width along +X, as you stand in the door facing in.
- **Primitives:** a box is placed by its minimum corner and grows along +X, +Y and +Z. A cylinder stands on its base centre along +Z. New features are placed just past the model's +X end.
- **Honest tools:** `tools.ts` gives each tool the phase that makes it work. Later tools render disabled with their phase number. Raise `CURRENT_PHASE` only when that phase's tools are built and tested. A tool of the current phase that is not built yet stays in `NOT_BUILT_YET`, disabled, until it is.
- **State:** one vanilla Zustand store per open workspace. Pure logic stays out of React so it can be tested without a browser.
- **Limits:** sizes from 0.1 mm to 1 km, positions within 1 km of the origin, and at most 500 features per model.

## Folder layout (`src/features/cad/`)

| Folder | Contents | Since |
| --- | --- | --- |
| `components/` | Workspace shell, toolbar, model tree, properties and feature forms, status bar, settings, licences, `LengthInput` | Phase 1 |
| `viewport/` | Canvas, grid, axes, datum planes, solids, camera rig, cursor tracker, WebGL guard | Phase 1 |
| `state/` | Workspace store and provider | Phase 1 |
| `types/`, `utils/` | Units and length parsing; grid snapping; camera maths | Phase 1 |
| `documents/` | Feature types and schemas (`features.ts`), sketch planes and outline checks (`sketch.ts`), the chamber and the cold store (`chamber.ts`, `store.ts`), the dependency graph (`graph.ts`) and the project file with migrations (`document.ts`) | Phase 2–4 |
| `engine/` | Message protocol, evaluator, geometry helpers, `KernelClient`, mesh cache, `KernelProvider` | Phase 2 |
| `workers/` | The geometry worker | Phase 2 |
| `modules/coldstore/` | The chamber's layout of bins (via `lib/coldLayout.ts`), and chamber and store figures with formulas | Phase 5 |
| `persistence/` | Saving to the account: the data layer (`projects.ts`) and `CloudProvider` | Phase 6 |
| `exporters/` | STL writer, GLB export, downloads (STEP is written in the worker) | Phase 6 |

## Phases

| Phase | Scope | State |
| --- | --- | --- |
| 0 | Audit and plan | Done |
| 1 | Workspace, viewport, datum planes, grid and snapping | Done |
| 2 | OpenCASCADE in a worker; box and cylinder as real, editable solids | Done |
| 3 | Project file, dependency graph, undo and redo; Union, Cut, Intersect, Shell, Move | Done |
| 4 | Sketches, extrude, revolve, fillet and chamfer, measuring clearances | Done |
| 5 | Cold-store designer: the chamber with panels, door, bins or racked cartons, cooling units, see-through view and figures; the cold store with its building, passage and chambers arranged by the booking site's rules | Done |
| 6 | Saving to the account, autosave and versions; exports: project file, exact STEP, STL and GLB meshes | Done |
| 7 | Hardening: not losing work, bad input, performance and memory budgets, a load budget, the release checklist ([RELEASE.md](RELEASE.md)) | Done; deploying needs the owner's sign-off |

## Decisions by the owner

- Two tables, `cad_projects` and `cad_versions`, instead of one per feature (phase 6).
- CAD persists through Supabase like the rest of the site, not through kashroot-api.
- The new tests run in CI.
- The product is named KashForge.
- The worker-only security policy above, instead of adding `'wasm-unsafe-eval'` to the site-wide policy. That site-wide change would not have been enough on its own, because the kernel also needs `'unsafe-eval'`; the worker-only policy gives both to worker scripts while pages stay strict.

## Still to do

- Open-source OpenCASCADE has no DXF writer and no sketch-constraint or assembly-mate solver. Those need Kashroot's own code later.

## Tests

| File | Covers | Needs |
| --- | --- | --- |
| `tests/cad-units.spec.ts` | Length parsing and formatting, volumes, areas | Nothing |
| `tests/cad-model.spec.ts` | Grid, datums, camera maths, tool phases, features, store | Nothing |
| `tests/cad-kernel.spec.ts` | The real OpenCASCADE build in Node: exact volumes for primitives, Booleans, Shell and Move (including the chamber with 100 mm walls and a door), sketch areas, extrude on every plane and direction, full and partial revolve, fillet and chamfer volumes against closed-form answers (including inside corners), edge rules, the STEP round trip, distances, closest points and touching, overlapping or inside, meshes, validity, the evaluator cache and dependency rebuilds, error messages | Nothing |
| `tests/cad-client.spec.ts` | `KernelClient` with a fake worker: merged edits, timeouts, stalls, crashes, restart limit, Retry; measurements wait for builds, replace each other, survive a restart | Nothing |
| `tests/cad-document.spec.ts` | The dependency graph rules; the project file: round trip, refusals, migrations | Nothing |
| `tests/cad-history.spec.ts` | Undo and redo of every kind of change, operation inputs, delete rules, history limit, save and load through the store, sketch drafts, the Measure tool's picks and stale answers | Nothing |
| `tests/cad-chamber.spec.ts` | Chamber limits and checks, its boxes, the layout worked out by hand against coldLayout's rules (bins, and cartons on racked places), figures and formulas, tonnes only from entered kg | Nothing |
| `tests/cad-store.spec.ts` | Store limits and checks, where arrangeStore stands each chamber (worked out by hand), turns, what does not fit, figures | Nothing |
| `tests/cad-local-copy.spec.ts` | The copy on this device: written, read back, damaged copies refused, no storage or refused storage never throws | Nothing |
| `tests/cad-fuzz.spec.ts` | 3,000 broken project files and 800 random chamber and store layouts: never a throw, never a non-number | Nothing |
| `tests/cad-kernel-fuzz.spec.ts` | 40 random models on the real OpenCASCADE build: built or refused in words, measured, exported | Nothing |
| `tests/cad-performance.spec.ts` | Budgets at the 500-feature limit: full build, one edit, memory over edits and rebuilds, the largest store's layout | Nothing |
| `tests/cad-exports.spec.ts` | The STL layout byte for byte, file names | Nothing |
| `tests/cad-projects.spec.ts` | Saving without a network: what is sent, every refusal in words, unsaved-change rules | Nothing |
| `supabase/tests/99i_kashforge_projects.sql` | The tables' rules in Postgres: own rows only, server-side saves, stale saves refused, versions kept and pruned | Postgres 16 (`supabase/tests/run.sh`) |
| `tests/cad-sketch.spec.ts` | Sketch planes, outline checks (corner radius, crossing or flat polygons), the revolve axis check, switching outline kind, input-kind rules | Nothing |
| `tests/cad-workspace.spec.ts` | The workspace in a browser under the production security policy, plus `/studio` | A running site (`KR_BASE_URL`) |
