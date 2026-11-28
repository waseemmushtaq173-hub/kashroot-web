# KashForge: architecture

KashForge is Kashroot's browser CAD workspace for agricultural engineering, starting with apple cold stores. It lives at `/studio/cad`, beside the older `/studio` designer. The older designer is unchanged except for a link card that points here.

## Three rules

1. **The features are the model.** Everything on screen can be rebuilt from them: each feature's type, parameters and, from phase 3, the features it builds on. Meshes are display caches and are never saved as the model.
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
- **Datum planes:** XY, XZ and YZ match Replicad's named planes exactly. A plane's Y axis is normal × X.
- **Primitives:** a box is placed by its minimum corner and grows along +X, +Y and +Z. A cylinder stands on its base centre along +Z. New features are placed just past the model's +X end.
- **Honest tools:** `tools.ts` gives each tool the phase that makes it work. Later tools render disabled with their phase number. Raise `CURRENT_PHASE` only when that phase's tools are built and tested.
- **State:** one vanilla Zustand store per open workspace. Pure logic stays out of React so it can be tested without a browser.
- **Limits:** sizes from 0.1 mm to 1 km, positions within 1 km of the origin, and at most 500 features per model.

## Folder layout (`src/features/cad/`)

| Folder | Contents | Since |
| --- | --- | --- |
| `components/` | Workspace shell, toolbar, model tree, properties and feature forms, status bar, settings, licences, `LengthInput` | Phase 1 |
| `viewport/` | Canvas, grid, axes, datum planes, solids, camera rig, cursor tracker, WebGL guard | Phase 1 |
| `state/` | Workspace store and provider | Phase 1 |
| `types/`, `utils/` | Units and length parsing; grid snapping; camera maths | Phase 1 |
| `documents/` | Feature types, schemas, limits and keys; the full versioned document in phase 3 | Phase 2 |
| `engine/` | Message protocol, evaluator, geometry helpers, `KernelClient`, mesh cache, `KernelProvider` | Phase 2 |
| `workers/` | The geometry worker | Phase 2 |
| `operations/` | Typed commands with undo and redo | Phase 3 |
| `modules/coldstore/` | Cold-store chamber generator | Phase 5 |
| `exporters/` | STEP, STL, GLB and native JSON | Phase 6 |

## Phases

| Phase | Scope | State |
| --- | --- | --- |
| 0 | Audit and plan | Done |
| 1 | Workspace, viewport, datum planes, grid and snapping | Done |
| 2 | OpenCASCADE in a worker; box and cylinder as real, editable solids | Done |
| 3 | Versioned document, commands, undo and redo | Next |
| 4 | Sketches, extrude, revolve, Booleans, measuring | Planned |
| 5 | Cold-store designer | Planned |
| 6 | Save, autosave, versions, exports | Planned |
| 7 | Hardening, performance, beta | Planned |

## Decisions by the owner

- Two tables, `cad_projects` and `cad_versions`, instead of one per feature (phase 6).
- CAD persists through Supabase like the rest of the site, not through kashroot-api.
- The new tests run in CI.
- The product is named KashForge.
- **Waiting for sign-off:** the worker-only security policy above. The owner approved adding `'wasm-unsafe-eval'` to the site-wide policy. That turned out to be unnecessary, but not sufficient on its own either: the kernel also needs `'unsafe-eval'`. The worker-only policy keeps pages strict instead.

## Still to do

- Open-source OpenCASCADE has no DXF writer and no sketch-constraint or assembly-mate solver. Those need Kashroot's own code later.

## Tests

| File | Covers | Needs |
| --- | --- | --- |
| `tests/cad-units.spec.ts` | Length parsing and formatting, volumes, areas | Nothing |
| `tests/cad-model.spec.ts` | Grid, datums, camera maths, tool phases, features, store | Nothing |
| `tests/cad-kernel.spec.ts` | The real OpenCASCADE build in Node: exact volumes, meshes, validity, the evaluator cache, kernel errors | Nothing |
| `tests/cad-client.spec.ts` | `KernelClient` with a fake worker: merged edits, timeouts, stalls, crashes, restart limit, Retry | Nothing |
| `tests/cad-workspace.spec.ts` | The workspace in a browser under the production security policy, plus `/studio` | A running site (`KR_BASE_URL`) |
