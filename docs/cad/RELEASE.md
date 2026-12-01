# KashForge: release checklist (beta)

KashForge is the 3D CAD workspace at `/studio/cad`, linked from `/studio` ("New: KashForge (beta)"). It is marked beta and not indexed by search engines. Everything it adds is new: no existing page, table, API route or sign-in changes, except the one link card on `/studio`, the worker-only security header in `next.config.ts`, and the new CI steps.

Production deployment needs the owner's sign-off.

## Before deploying

1. **The database.** In Supabase → SQL Editor, run `supabase/migrations/20261203000000_kashforge_projects.sql` (or the whole `supabase/RUN_THIS_ONCE.sql`, which is safe to run again). It adds `cad_projects`, `cad_versions`, `kr_cad_save` and `kr_cad_delete`, and touches nothing else. Check it took:

   ```sql
   select to_regclass('public.cad_projects') as projects,
          to_regclass('public.cad_versions') as versions,
          to_regprocedure('public.kr_cad_save(uuid,integer,text,jsonb,text,boolean)') as save_function;
   ```

   All three must be non-null. Until then KashForge works, and says saving is not set up yet.

2. **CI is green** on the branch: typecheck, lint, the production build, the CAD tests (`tests/cad-*.spec.ts`, including fuzzing and budgets), and the database security tests (`scripts/check-sql.mjs` and `supabase/tests/run.sh`).

## Right after deploying

3. **Security headers.** Open `/studio/cad` and check the page's `Content-Security-Policy` is the site's usual one (no `unsafe-eval` on the page). Then find the geometry worker's script (`/_next/static/chunks/turbopack-worker-….js`, in the browser's network tab) and check it alone carries `script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'`. The browser test `OpenCASCADE loads in its worker while pages keep the strict security policy` checks this on a production build.

4. **The kernel is sent compressed.** `curl -sI -H 'Accept-Encoding: br, gzip' https://<site>/_next/static/media/<name>.wasm` should show a `content-encoding`. Uncompressed it is 22.9 MB; compressed about 6.9 MB.

## Smoke test (five minutes)

5. `/studio` shows the KashForge card; it opens `/studio/cad`. The status bar reaches "OpenCASCADE ready".
6. Make a box, then a cold store (Create → Cold store). The store's figures show "Measured by OpenCASCADE".
7. Signed out: Save says to sign in. Sign in (the link comes back to KashForge), Save: the status shows "Saved · revision 1". Change something: a few seconds later it shows a new revision.
8. Open: the project is listed with its versions. Open an earlier version and save: the newest revision is "Restored revision N".
9. Open the project in a second tab, save there, then save in the first: the first is refused with "saved somewhere else", nothing written over.
10. Export each file. The STEP opens in another CAD program (FreeCAD, for one) with the bodies named, in millimetres.
11. Reload with unsaved changes: the browser asks first; after the reload the work is offered back.
12. Licences (status bar) names OpenCASCADE, its LGPL licence, its source and the kernel file.

## Rolling back

KashForge stands on its own. To take it out of sight, remove the card from `src/app/studio/page.tsx`; to take it out entirely, revert the merge. The database tables can stay unused. Only if the saved projects should go too:

```sql
-- Deletes every saved KashForge project. There is no undo.
drop function if exists public.kr_cad_save(uuid, integer, text, jsonb, text, boolean);
drop function if exists public.kr_cad_delete(uuid);
drop table if exists public.cad_versions;
drop table if exists public.cad_projects;
```

## Measured budgets

| What | Measured | Budget (a test fails past it) | Test |
| --- | --- | --- | --- |
| JavaScript for `/studio/cad` | 858 KB compressed | 1,100 KB | `tests/cad-workspace.spec.ts` (load budget) |
| The kernel (WebAssembly) | 6.9 MB compressed | 8 MB | same |
| Until OpenCASCADE is ready, local server | 1.7–2.0 s | 20 s | same |
| A 500-feature model, full build | 3.0 s | 90 s | `tests/cad-performance.spec.ts` |
| One edit in that model | 18 ms, 2 features rebuilt | 3 s | same |
| Memory over 30 edits and 5 rebuilds | no growth (100 MB heap) | 64 MB / 32 MB of growth | same |
| A 12-chamber store laid out | 3.5 ms, 52,224 cartons | 500 ms | same |

On a slow mobile connection the first visit's 6.9 MB kernel download takes a while (the status bar shows its progress); later visits load it from this device (the site's service worker keeps `/_next/static`).

## What the beta does not do

- No refrigeration load, cooling capacity or thermal estimate anywhere; tonnes only from the kg a person enters.
- Sketches are sized by typed values: no geometric constraints (OpenCASCADE has no sketch solver).
- Fillet and chamfer work on edges named by a rule (vertical, top, bottom, all), not on edges picked one by one.
- No STEP import yet (export only).
- A chamber's bins, cartons, racking and cooling units are drawn from its layout, not modelled as solids: they are in GLB exports, not STEP or STL.
- One copy of unsaved work per browser: with two tabs open, the last one to change something keeps its copy.
- No shared editing: a project belongs to one account; a second tab or device cannot save over a newer revision.
