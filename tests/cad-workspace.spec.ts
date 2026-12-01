/**
 * KashForge in a real browser: /studio/cad opens, draws its 3D view,
 * selects planes from the tree and from the view, snaps the pointer reading
 * to the grid, checks typed lengths, and labels unbuilt tools honestly.
 * Needs the site running (KR_BASE_URL, default http://localhost:3000).
 * Run: npx playwright test tests/cad-workspace.spec.ts
 */
import { readFileSync } from 'node:fs';

import { expect, test, type Page } from '@playwright/test';

const VIEWPORT = '[data-testid="cad-viewport"]';

/** Uncaught errors on the page, and console errors from three.js, WebGL, React or the CAD code. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && /three|webgl|react|\[cad\]|hydrat/i.test(m.text())) errors.push(`console: ${m.text()}`);
  });
  return errors;
}

async function openStudio(page: Page) {
  await page.goto('/studio/cad');
  await expect(page.locator(`${VIEWPORT} canvas`)).toBeVisible({ timeout: 60_000 });
}

/** A point in the 3D view, as an offset in pixels from its centre. */
async function viewPoint(page: Page, dx: number, dy: number) {
  const box = await page.locator(VIEWPORT).boundingBox();
  if (!box) throw new Error('3D view has no size');
  return { x: box.x + box.width / 2 + dx, y: box.y + box.height / 2 + dy };
}

async function readCursor(page: Page): Promise<{ x: number; y: number } | null> {
  const text = (await page.getByTestId('cad-cursor').textContent()) ?? '';
  const m = /X (-?[\d,.]+)\s+Y (-?[\d,.]+) mm/.exec(text);
  return m ? { x: Number(m[1].replace(/,/g, '')), y: Number(m[2].replace(/,/g, '')) } : null;
}

test.describe('KashForge workspace', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('opens with a 3D view, and tools from later phases are disabled with their phase', async ({ page }) => {
    const errors = watchErrors(page);
    await openStudio(page);
    await expect(page).toHaveTitle(/KashForge/);
    await expect(page.getByRole('toolbar', { name: 'Modelling tools' })).toBeVisible();

    for (const id of ['new', 'open', 'save', 'export', 'select', 'sketch', 'box', 'cylinder', 'chamber', 'store', 'fit', 'grid', 'axes', 'settings']) {
      await expect(page.locator(`[data-tool="${id}"]`), id).toBeEnabled();
    }
    // Built, but waiting for something to work on: disabled with the reason as the tooltip.
    for (const [id, reason] of [['undo', 'Nothing to undo.'], ['redo', 'Nothing to redo.'], ['cut', 'Needs two solids.'], ['shell', 'Needs a solid.'], ['move', 'Needs a solid.'], ['extrude', 'Needs a sketch.'], ['revolve', 'Needs a sketch.'], ['measure', 'Needs two bodies to measure between.']]) {
      const button = page.locator(`[data-tool="${id}"]`);
      await expect(button, id).toBeDisabled();
      await expect(button, id).toHaveAttribute('title', new RegExp(`${reason}$`));
    }
    // Every tool is built now; any added later is shown disabled with its phase.
    const later: [string, number][] = [];
    for (const [id, phase] of later) {
      const button = page.locator(`[data-tool="${id}"]`);
      await expect(button, id).toBeDisabled();
      await expect(button, id).toHaveAttribute('aria-label', new RegExp(`arrives in phase ${phase}$`));
    }
    expect(errors).toEqual([]);
  });

  test('OpenCASCADE loads in its worker while pages keep the strict security policy', async ({ page }) => {
    const errors = watchErrors(page);
    const response = await page.goto('/studio/cad');
    const pagePolicy = response?.headers()['content-security-policy'] ?? '';
    expect(pagePolicy).toContain("script-src 'self'");
    expect(pagePolicy).not.toContain('unsafe-eval');
    expect(pagePolicy).not.toContain('wasm-unsafe-eval');

    await expect(page.getByTestId('cad-kernel')).toHaveText('OpenCASCADE ready', { timeout: 60_000 });
    const workerUrl = page.workers().map((w) => w.url()).find((u) => /turbopack-worker-/.test(u));
    expect(workerUrl, 'geometry worker').toBeTruthy();
    const workerPolicy = (await page.request.get(workerUrl!.split('#')[0])).headers()['content-security-policy'];
    expect(workerPolicy).toBe("default-src 'self'; script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'; connect-src 'self'; object-src 'none'; base-uri 'none'");
    expect(errors).toEqual([]);
  });

  test('creates a 12 × 8 × 5 m chamber as a real solid, then edits it', async ({ page }) => {
    const errors = watchErrors(page);
    await openStudio(page);
    await page.locator('[data-tool="box"]').click();
    const form = page.getByRole('form', { name: 'New box' });
    await expect(form).toBeVisible();

    await form.getByLabel('Length (X)').fill('12 m');
    await form.getByLabel('Width (Y)').fill('8000');
    await form.getByLabel('Height (Z)').fill('5,000');
    await form.getByRole('button', { name: 'Create box' }).click();

    const tree = page.getByRole('navigation', { name: 'Model tree' });
    await expect(tree.getByRole('button', { name: 'Box 1', exact: true })).toHaveAttribute('aria-current', 'true');
    const measurements = page.getByRole('region', { name: 'Measurements' });
    await expect(measurements).toContainText('480 m³', { timeout: 60_000 });
    await expect(measurements).toContainText('392 m²');
    await expect(measurements).toContainText('12,000 × 8,000 × 5,000 mm');

    const height = page.getByRole('complementary', { name: 'Properties' }).getByLabel('Height (Z)');
    await height.fill('6000');
    await height.press('Enter');
    await expect(measurements).toContainText('576 m³', { timeout: 30_000 });
    expect(errors).toEqual([]);
  });

  test('the create form refuses bad sizes; a cylinder is picked in the view; delete is undoable', async ({ page }) => {
    const errors = watchErrors(page);
    await openStudio(page);
    await expect(page.getByTestId('cad-kernel')).toHaveText('OpenCASCADE ready', { timeout: 60_000 });

    await page.locator('[data-tool="cylinder"]').click();
    const form = page.getByRole('form', { name: 'New cylinder' });
    const radius = form.getByLabel('Radius');
    await radius.fill('0');
    await radius.press('Tab');
    await expect(form.getByRole('alert')).toContainText('more than 0 mm');
    await expect(form.getByRole('button', { name: 'Create cylinder' })).toBeDisabled();
    await radius.fill('500');
    await radius.press('Tab');
    await expect(form.getByRole('button', { name: 'Create cylinder' })).toBeEnabled();
    await form.getByRole('button', { name: 'Create cylinder' }).click();
    await expect(page.getByRole('region', { name: 'Measurements' })).toContainText('785.398 L', { timeout: 60_000 });

    // Hide the origin planes so the only thing at the centre of the view is the cylinder.
    await page.getByRole('button', { name: 'Hide all origin planes' }).click();
    const sky = await viewPoint(page, 0, -330);
    await page.mouse.click(sky.x, sky.y);
    await expect(page.getByText('Selected: nothing')).toBeVisible();
    const centre = await viewPoint(page, 0, 0);
    await page.mouse.click(centre.x, centre.y);
    await expect(page.getByText('Selected: Cylinder 1')).toBeVisible();

    await page.getByRole('button', { name: 'Delete Cylinder 1' }).click();
    await expect(page.getByText('No features yet.')).toBeVisible();
    await page.locator('[data-tool="undo"]').click();
    await expect(page.getByRole('navigation', { name: 'Model tree' }).getByRole('button', { name: 'Cylinder 1', exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });


  test('builds a cold-store chamber: hollow with 100 mm walls, cut a door, edit the door, undo', async ({ page }) => {
    const errors = watchErrors(page);
    await openStudio(page);
    await expect(page.getByTestId('cad-kernel')).toHaveText('OpenCASCADE ready', { timeout: 60_000 });
    const tree = page.getByRole('navigation', { name: 'Model tree' });
    const properties = page.getByRole('complementary', { name: 'Properties' });
    const measurements = page.getByRole('region', { name: 'Measurements' });

    // The chamber: 12 × 8 × 5 m.
    await page.locator('[data-tool="box"]').click();
    let form = page.getByRole('form', { name: 'New box' });
    await form.getByLabel('Length (X)').fill('12 m');
    await form.getByLabel('Width (Y)').fill('8 m');
    await form.getByLabel('Height (Z)').fill('5 m');
    await form.getByRole('button', { name: 'Create box' }).click();
    await expect(measurements).toContainText('480 m\u00B3', { timeout: 30_000 });

    // Hollow it: walls, floor and roof 100 mm thick. Box 1 is selected, so it is the solid offered.
    await page.locator('[data-tool="shell"]').click();
    form = page.getByRole('form', { name: 'New shell' });
    await expect(form.getByLabel('Solid')).toHaveValue(/f-/);
    await form.getByRole('button', { name: 'Apply shell' }).click();
    await expect(measurements).toContainText('38.208 m\u00B3', { timeout: 30_000 });

    // The door cutter: 1.2 m wide, 2.4 m high, starting on the inner floor and passing through the front wall.
    await page.locator('[data-tool="box"]').click();
    form = page.getByRole('form', { name: 'New box' });
    await form.getByLabel('Length (X)').fill('1200');
    await form.getByLabel('Width (Y)').fill('250');
    await form.getByLabel('Height (Z)').fill('2400');
    await form.getByLabel('Corner X').fill('5400');
    await form.getByLabel('Corner Y').fill('-100');
    await form.getByLabel('Corner Z').fill('100');
    await form.getByRole('button', { name: 'Create box' }).click();

    // Cut it from the shell.
    await tree.getByRole('button', { name: 'Shell 1', exact: true }).click();
    await page.locator('[data-tool="cut"]').click();
    form = page.getByRole('form', { name: 'New cut' });
    await form.getByRole('checkbox', { name: 'Box 2' }).check();
    await form.getByRole('button', { name: 'Apply cut' }).click();
    await expect(measurements).toContainText('37.92 m\u00B3', { timeout: 30_000 });

    // One body is left; it opens to show what it is built from.
    await expect(tree.getByRole('button', { name: 'Cut 1', exact: true })).toHaveAttribute('aria-current', 'true');
    await expect(tree.getByRole('button', { name: 'Box 2', exact: true })).toBeHidden();
    await tree.getByRole('button', { name: 'Show what Cut 1 is built from' }).click();
    await tree.getByRole('button', { name: 'Box 2', exact: true }).click();
    await expect(properties).toContainText('part of Cut 1');

    // Widen the door to 1.5 m: Cut 1 follows.
    const width = properties.getByLabel('Length (X)');
    await width.fill('1500');
    await width.press('Enter');
    await tree.getByRole('button', { name: 'Cut 1', exact: true }).click();
    await expect(measurements).toContainText(`${Number((480 - 11.8 * 7.8 * 4.8 - 1.5 * 0.1 * 2.4).toFixed(3))} m\u00B3`, { timeout: 30_000 });

    // Undo (keyboard) takes the door back to 1.2 m; redo (toolbar) widens it again.
    await page.keyboard.press('Control+z');
    await expect(measurements).toContainText('37.92 m\u00B3', { timeout: 30_000 });
    await expect(page.locator('[data-tool="redo"]')).toHaveAttribute('title', /^Redo Change Box 2/);
    await page.locator('[data-tool="redo"]').click();
    await expect(measurements).toContainText('37.848 m\u00B3', { timeout: 30_000 });

    // A solid that is part of Cut 1 cannot be deleted on its own.
    await tree.getByRole('button', { name: 'Box 2', exact: true }).click();
    await expect(properties).toContainText('To delete this, delete Cut 1 first.');
    expect(errors).toEqual([]);
  });

  test('a sketch becomes a solid by Extrude, and editing the sketch updates the solid', async ({ page }) => {
    const errors = watchErrors(page);
    await openStudio(page);
    await expect(page.getByTestId('cad-kernel')).toHaveText('OpenCASCADE ready', { timeout: 60_000 });
    const tree = page.getByRole('navigation', { name: 'Model tree' });
    const properties = page.getByRole('complementary', { name: 'Properties' });
    const measurements = page.getByRole('region', { name: 'Measurements' });

    // A 4 × 3 m floor outline on the ground plane.
    await page.locator('[data-tool="sketch"]').click();
    let form = page.getByRole('form', { name: 'New sketch' });
    await expect(form.getByLabel('Datum plane')).toHaveValue('XY');
    await form.getByLabel('Width (along X)').fill('4 m');
    await form.getByLabel('Height (along Y)').fill('3 m');
    await form.getByRole('button', { name: 'Create sketch' }).click();
    await expect(measurements).toContainText('12 m\u00B2', { timeout: 60_000 });
    await expect(measurements).not.toContainText('Volume');

    // Push it 2 m up into a solid; the sketch is then part of the extrusion.
    await page.locator('[data-tool="extrude"]').click();
    form = page.getByRole('form', { name: 'New extrude' });
    await expect(form.getByLabel('Direction')).toHaveValue('normal');
    await form.getByLabel('Distance').fill('2 m');
    await form.getByRole('button', { name: 'Apply extrude' }).click();
    await expect(measurements).toContainText('24 m\u00B3', { timeout: 30_000 });
    await expect(measurements).toContainText('4,000 \u00D7 3,000 \u00D7 2,000 mm');
    await expect(page.locator('[data-tool="extrude"]')).toBeDisabled(); // no free sketch is left

    // Widen the outline to 5 m: the extrusion follows.
    await tree.getByRole('button', { name: 'Show what Extrude 1 is built from' }).click();
    await tree.getByRole('button', { name: 'Sketch 1', exact: true }).click();
    await expect(properties).toContainText('part of Extrude 1');
    const width = properties.getByLabel('Width (along X)');
    await width.fill('5 m');
    await width.press('Enter');
    await tree.getByRole('button', { name: 'Extrude 1', exact: true }).click();
    await expect(measurements).toContainText('30 m\u00B3', { timeout: 30_000 });
    expect(errors).toEqual([]);
  });

  test('rounds the corners of a chamber with Fillet; a radius too big is refused with the reason, and undone', async ({ page }) => {
    const errors = watchErrors(page);
    await openStudio(page);
    await expect(page.getByTestId('cad-kernel')).toHaveText('OpenCASCADE ready', { timeout: 60_000 });
    const properties = page.getByRole('complementary', { name: 'Properties' });
    const measurements = page.getByRole('region', { name: 'Measurements' });

    await page.locator('[data-tool="box"]').click();
    let form = page.getByRole('form', { name: 'New box' });
    await form.getByLabel('Length (X)').fill('4 m');
    await form.getByLabel('Width (Y)').fill('3 m');
    await form.getByLabel('Height (Z)').fill('2 m');
    await form.getByRole('button', { name: 'Create box' }).click();
    await expect(measurements).toContainText('24 m\u00B3', { timeout: 60_000 });

    // Round the four wall corners: each loses (1 − π/4)·r² along its 2 m height.
    await page.locator('[data-tool="fillet"]').click();
    form = page.getByRole('form', { name: 'New fillet' });
    await expect(form.getByLabel('Edges')).toHaveValue('vertical');
    await form.getByLabel('Radius').fill('500');
    await form.getByRole('button', { name: 'Apply fillet' }).click();
    const rounded = Number((24 - 4 * (1 - Math.PI / 4) * 0.5 ** 2 * 2).toFixed(3));
    await expect(measurements).toContainText(`${rounded} m\u00B3`, { timeout: 30_000 });

    // Wider than half the 3 m side: OpenCASCADE cannot fit it, and the panel says so; the last good shape stays.
    const radius = properties.getByLabel('Radius');
    await radius.fill('1600');
    await radius.press('Enter');
    await expect(properties.getByText(/A 1,600 mm fillet is too big for these edges/)).toBeVisible({ timeout: 30_000 });
    await expect(measurements).toContainText(`${rounded} m\u00B3`);
    // Focus is still in the field, where Ctrl+Z is the browser's text undo; the toolbar undoes the change.
    await expect(page.locator('[data-tool="undo"]')).toHaveAttribute('title', /^Undo Change Fillet 1/);
    await page.locator('[data-tool="undo"]').click();
    await expect(properties.getByText(/too big for these edges/)).toBeHidden({ timeout: 30_000 });
    await expect(properties.getByLabel('Radius')).toHaveValue('500');
    expect(errors).toEqual([]);
  });

  test('measures the clearance between two solids on their exact shapes, and says when they overlap', async ({ page }) => {
    const errors = watchErrors(page);
    await openStudio(page);
    await expect(page.getByTestId('cad-kernel')).toHaveText('OpenCASCADE ready', { timeout: 60_000 });
    const tree = page.getByRole('navigation', { name: 'Model tree' });
    const properties = page.getByRole('complementary', { name: 'Properties' });
    const clearance = page.getByRole('region', { name: 'Clearance' });
    const addBox = async (x: string) => {
      await page.locator('[data-tool="box"]').click();
      const form = page.getByRole('form', { name: 'New box' });
      await form.getByLabel('Length (X)').fill('1000');
      await form.getByLabel('Width (Y)').fill('1000');
      await form.getByLabel('Corner X').fill(x);
      await form.getByRole('button', { name: 'Create box' }).click();
    };
    await addBox('0');
    await expect(page.locator('[data-tool="measure"]')).toBeDisabled();
    await addBox('2500');

    // A rack 1.5 m from a wall.
    await page.locator('[data-tool="measure"]').click();
    await expect(properties.getByLabel('From')).toHaveValue(/f-/);
    await expect(clearance).toContainText('1,500 mm', { timeout: 30_000 });
    await expect(clearance).toContainText('Along X1,500 mm');
    await expect(page.locator('[data-tool="measure"]')).toHaveAttribute('aria-pressed', 'true');

    // Move it: Done, edit, measure again.
    await properties.getByRole('button', { name: 'Done' }).click();
    await tree.getByRole('button', { name: 'Box 2', exact: true }).click();
    const cornerX = properties.getByLabel('Corner X');
    await cornerX.fill('3000');
    await cornerX.press('Enter');
    await page.locator('[data-tool="measure"]').click();
    await expect(clearance).toContainText('2,000 mm', { timeout: 30_000 });

    // Undo keeps the tool open and measures the restored shape; too close becomes an overlap.
    await page.locator('[data-tool="undo"]').click();
    await expect(clearance).toContainText('1,500 mm', { timeout: 30_000 });
    await properties.getByRole('button', { name: 'Done' }).click();
    await tree.getByRole('button', { name: 'Box 2', exact: true }).click();
    await properties.getByLabel('Corner X').fill('500');
    await properties.getByLabel('Corner X').press('Enter');
    await page.locator('[data-tool="measure"]').click();
    await expect(clearance).toContainText('Box 2 and Box 1 overlap', { timeout: 30_000 }); // Box 2 was selected, so it is "From"
    await expect(clearance).toContainText('They share 500 L');
    await page.keyboard.press('Escape');
    await expect(clearance).toBeHidden();
    expect(errors).toEqual([]);
  });

  test('designs a cold-store chamber: panels built by OpenCASCADE, bins laid out by Kashroot\u2019s rules, figures with formulas', async ({ page }) => {
    const errors = watchErrors(page);
    await openStudio(page);
    await expect(page.getByTestId('cad-kernel')).toHaveText('OpenCASCADE ready', { timeout: 60_000 });
    const properties = page.getByRole('complementary', { name: 'Properties' });

    await page.locator('[data-tool="chamber"]').click();
    const form = page.getByRole('form', { name: 'New chamber' });
    // The figures follow the values while the form is open.
    const preview = form.getByRole('region', { name: 'Chamber figures' });
    await expect(preview).toContainText('96 m\u00B2');
    await expect(preview).toContainText('192');
    await form.getByLabel('Kg in one bin').fill('350');
    await form.getByLabel('Kg in one bin').press('Tab');
    await expect(preview).toContainText('67.2 t');
    await form.getByRole('button', { name: 'Create chamber' }).click();

    // Built: OpenCASCADE's panel volume is the formula's 43.528 m³.
    const figures = properties.getByRole('region', { name: 'Chamber figures' });
    await expect(figures).toContainText('Measured by OpenCASCADE.', { timeout: 60_000 });
    await expect(figures).toContainText('43.528 m\u00B3');
    await expect(figures).toContainText('8 rows from the door \u00D7 4 stacks');
    await expect(properties.getByLabel('See through the panels')).toBeChecked();

    // A longer chamber: 9 rows, 216 bins, and the panels are rebuilt.
    const length = properties.getByLabel('Length, door to back wall');
    await length.fill('14 m');
    await length.press('Enter');
    await expect(figures).toContainText('9 rows from the door');
    await expect(figures).toContainText('216 bins \u00D7 350 kg');
    await expect(figures).toContainText(`${Number(((8.2 * 14.2 * 6.2 - 14 * 8 * 6 - 0.72)).toFixed(3))} m\u00B3`, { timeout: 30_000 });

    // A door wider than the wall is refused with the reason.
    const doorWidth = properties.getByLabel('Door width');
    await doorWidth.fill('6 m');
    await doorWidth.press('Enter');
    await expect(properties.getByRole('alert')).toContainText('The door does not fit in the front wall');
    expect(errors).toEqual([]);
  });

  test('designs a cold store: the building, chambers along the passage by the booking site\u2019s rules, and its figures', async ({ page }) => {
    const errors = watchErrors(page);
    await openStudio(page);
    await expect(page.getByTestId('cad-kernel')).toHaveText('OpenCASCADE ready', { timeout: 60_000 });
    const properties = page.getByRole('complementary', { name: 'Properties' });

    await page.locator('[data-tool="store"]').click();
    const form = page.getByRole('form', { name: 'New cold store' });
    const preview = form.getByRole('region', { name: 'Store figures' });
    await expect(preview).toContainText('504 m\u00B2');
    await expect(preview).toContainText('4 chambers \u00D7 192');
    await form.getByRole('button', { name: 'Create cold store' }).click();

    // Built: the building and four chambers, every panel measured by OpenCASCADE.
    const figures = properties.getByRole('region', { name: 'Store figures' });
    await expect(figures).toContainText('Measured by OpenCASCADE.', { timeout: 60_000 });
    await expect(figures).toContainText(`${Number((186.3735 + 4 * 43.528).toFixed(3))} m\u00B3`);

    // Six chambers do not all fit in an 18 m deep building: the two that do not are named.
    const count = properties.getByLabel('How many chambers');
    await count.fill('6');
    await count.press('Enter');
    await expect(figures).toContainText('4 of 6');
    await expect(figures.getByRole('alert').first()).toContainText('Chamber 5 does not fit on the left of the passage');

    // A deeper building makes room for them.
    const depth = properties.getByLabel('Width, front to back');
    await depth.fill('26 m');
    await depth.press('Enter');
    await expect(figures).toContainText('6 chambers \u00D7 192', { timeout: 30_000 });
    await expect(figures.getByRole('alert')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('a chamber of apple cartons on racked places: labels, counts and racking follow the choice', async ({ page }) => {
    const errors = watchErrors(page);
    await openStudio(page);
    await expect(page.getByTestId('cad-kernel')).toHaveText('OpenCASCADE ready', { timeout: 60_000 });
    await page.locator('[data-tool="chamber"]').click();
    const form = page.getByRole('form', { name: 'New chamber' });
    await expect(form.getByLabel('Place length')).toHaveCount(0); // bins are their own base
    await form.getByLabel('Stored as').selectOption('cartons');
    await expect(form.getByLabel('Carton length')).toHaveValue('500');
    await expect(form.getByLabel('Place length')).toHaveValue('1,200');
    const preview = form.getByRole('region', { name: 'Chamber figures' });
    await expect(preview).toContainText('8 a layer \u00D7 17 layers');
    await expect(preview).toContainText('32 places \u00D7 136');
    await form.getByRole('button', { name: 'Create chamber' }).click();
    const figures = page.getByRole('complementary', { name: 'Properties' }).getByRole('region', { name: 'Chamber figures' });
    await expect(figures).toContainText('Measured by OpenCASCADE.', { timeout: 60_000 });
    await expect(figures).toContainText('4,352');
    expect(errors).toEqual([]);
  });

  test('saving says plainly when this copy of the site has no database to save to, and nothing is lost', async ({ page }) => {
    const errors = watchErrors(page);
    await openStudio(page);
    await expect(page.getByTestId('cad-save-status')).toHaveText('New project');
    await page.locator('[data-tool="box"]').click();
    await page.getByRole('form', { name: 'New box' }).getByRole('button', { name: 'Create box' }).click();
    await expect(page.getByTestId('cad-save-status')).toHaveText('Not saved to your account');

    // Save, from the toolbar and with Ctrl+S: refused with the reason, the model untouched.
    await page.locator('[data-tool="save"]').click();
    const problem = page.getByRole('alert').filter({ hasText: 'not connected to' });
    await expect(problem).toContainText('Saving needs Kashroot\u2019s database');
    await expect(page.getByTestId('cad-save-status')).toHaveText('Not saved');
    await problem.getByRole('button', { name: 'Dismiss' }).click();
    await expect(problem).toBeHidden();
    await page.keyboard.press('Control+s');
    await expect(problem).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Model tree' }).getByRole('button', { name: 'Box 1', exact: true })).toBeVisible();

    // Open says the same, and Escape closes it.
    await page.locator('[data-tool="open"]').click();
    const dialog = page.getByRole('dialog', { name: 'Your projects' });
    await expect(dialog).toContainText('not connected to Kashroot\u2019s database');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    expect(errors).toEqual([]);
  });

  test('exports the project file, exact STEP, and STL and GLB meshes; the project file opens again', async ({ page }) => {
    const errors = watchErrors(page);
    await openStudio(page);
    await expect(page.getByTestId('cad-kernel')).toHaveText('OpenCASCADE ready', { timeout: 60_000 });
    await page.locator('[data-tool="box"]').click();
    const form = page.getByRole('form', { name: 'New box' });
    await form.getByLabel('Length (X)').fill('1000');
    await form.getByLabel('Width (Y)').fill('1000');
    await form.getByRole('button', { name: 'Create box' }).click();
    await expect(page.getByRole('region', { name: 'Measurements' })).toContainText('1 m\u00B3', { timeout: 60_000 });

    await page.locator('[data-tool="export"]').click();
    const dialog = page.getByRole('dialog', { name: 'Export' });
    await expect(dialog).toContainText('1 body shown and built');
    const download = async (title: string) => {
      const [file] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: `Download ${title}` }).click()]);
      const path = await file.path();
      return { name: file.suggestedFilename(), bytes: readFileSync(path!) };
    };

    const project = await download('KashForge project (.kashforge.json)');
    expect(project.name).toBe('Untitled-project.kashforge.json');
    const doc = JSON.parse(project.bytes.toString('utf8'));
    expect(doc).toMatchObject({ format: 'kashforge', units: 'mm', features: [{ name: 'Box 1', params: { length: 1000, width: 1000, height: 1000 } }] });

    const step = await download('STEP (.step)');
    expect(step.name).toBe('Untitled-project.step');
    expect(step.bytes.toString('utf8', 0, 13)).toBe('ISO-10303-21;');
    expect(step.bytes.toString('utf8')).toContain("'Box 1'");

    const stl = await download('STL (.stl)');
    // A box is 12 triangles: 84 bytes of header and count, 50 a triangle.
    expect(stl.bytes.readUInt32LE(80)).toBe(12);
    expect(stl.bytes.length).toBe(84 + 50 * 12);

    const glb = await download('GLB (.glb)');
    expect(glb.bytes.toString('ascii', 0, 4)).toBe('glTF');
    await page.keyboard.press('Escape');

    // The project file opens again: the box comes back after a new, empty project.
    await page.locator('[data-tool="new"]').click();
    await expect(page.getByRole('navigation', { name: 'Model tree' }).getByRole('button', { name: 'Box 1', exact: true })).toBeHidden();
    await page.locator('[data-tool="open"]').click();
    await page.getByRole('dialog', { name: 'Your projects' }).getByLabel('Open a project file from this device…').setInputFiles({ name: project.name, mimeType: 'application/json', buffer: project.bytes });
    await expect(page.getByRole('navigation', { name: 'Model tree' }).getByRole('button', { name: 'Box 1', exact: true })).toBeVisible();
    // A file is not a project in the account: the next save makes a new one.
    await expect(page.getByTestId('cad-save-status')).toHaveText('Not saved to your account');
    expect(errors).toEqual([]);
  });

  test('unsaved work survives a reload: offered back from this device, restored, or discarded', async ({ page }) => {
    const errors = watchErrors(page);
    await openStudio(page);
    const tree = page.getByRole('navigation', { name: 'Model tree' });
    await page.locator('[data-tool="box"]').click();
    await page.getByRole('form', { name: 'New box' }).getByRole('button', { name: 'Create box' }).click();
    await page.locator('[data-tool="cylinder"]').click();
    await page.getByRole('form', { name: 'New cylinder' }).getByRole('button', { name: 'Create cylinder' }).click();
    await expect(tree.getByRole('button', { name: 'Cylinder 1', exact: true })).toBeVisible();
    // The copy is written a moment after a change.
    await page.waitForTimeout(1500);

    // The browser asks before leaving with unsaved changes; reload anyway.
    page.once('dialog', (d) => void d.accept());
    await page.reload();
    await expect(page.getByTestId('cad-viewport')).toBeVisible({ timeout: 60_000 });
    const offer = page.getByRole('region', { name: 'Unsaved work on this device' });
    await expect(offer).toContainText('Untitled project\u201D, 2 features');
    await expect(tree.getByRole('button', { name: 'Box 1', exact: true })).toBeHidden();
    await offer.getByRole('button', { name: 'Restore it' }).click();
    await expect(offer).toBeHidden();
    await expect(tree.getByRole('button', { name: 'Box 1', exact: true })).toBeVisible();
    await expect(tree.getByRole('button', { name: 'Cylinder 1', exact: true })).toBeVisible();
    await expect(page.getByTestId('cad-save-status')).toHaveText('Not saved to your account');

    // Discarded: not offered again.
    await page.waitForTimeout(1500);
    page.once('dialog', (d) => void d.accept());
    await page.reload();
    await page.getByRole('region', { name: 'Unsaved work on this device' }).getByRole('button', { name: 'Discard it' }).click();
    await page.reload();
    await expect(page.getByTestId('cad-viewport')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('region', { name: 'Unsaved work on this device' })).toBeHidden();
    expect(errors).toEqual([]);
  });

  test('load budget: JavaScript, the kernel download, and time until OpenCASCADE is ready', async ({ page }) => {
    // Measured on a production build: about 860 KB of JavaScript and a 6.9 MB compressed kernel,
    // ready in about 2 s on a local server. The budgets leave room, and catch a regression.
    const sizes = { js: 0, wasm: 0 };
    const counting: Promise<void>[] = [];
    page.on('requestfinished', (req) =>
      counting.push(
        req.sizes().then(
          (s) => {
            if (/\.wasm(\?|$)/.test(req.url())) sizes.wasm += s.responseBodySize;
            else if (/\.js(\?|#|$)/.test(req.url())) sizes.js += s.responseBodySize;
          },
          () => undefined,
        ),
      ),
    );
    const started = Date.now();
    await page.goto('/studio/cad');
    await expect(page.getByTestId('cad-kernel')).toHaveText('OpenCASCADE ready', { timeout: 60_000 });
    const readyMs = Date.now() - started;
    await Promise.all(counting);
    console.log(`load: ${(sizes.js / 1024).toFixed(0)} KB JavaScript, ${(sizes.wasm / 1024 / 1024).toFixed(2)} MB kernel, ready in ${readyMs} ms`);
    expect(sizes.js).toBeLessThan(1100 * 1024);
    // Sent compressed: uncompressed it is 22.9 MB.
    expect(sizes.wasm).toBeGreaterThan(0);
    expect(sizes.wasm).toBeLessThan(8 * 1024 * 1024);
    expect(readyMs).toBeLessThan(20_000);
  });

  test('the licence notice names OpenCASCADE, its licence, its source and the kernel file', async ({ page }) => {
    await openStudio(page);
    await expect(page.getByTestId('cad-kernel')).toHaveText('OpenCASCADE ready', { timeout: 60_000 });
    await page.getByRole('button', { name: 'Licences' }).click();
    const dialog = page.getByRole('dialog', { name: 'Open-source software in KashForge' });
    await expect(dialog).toContainText('GNU Lesser General Public License version 2.1');
    await expect(dialog).toContainText('© 2023 QuaroTech Sàrl');
    for (const name of ['GNU LGPL 2.1', 'Open CASCADE exception', 'MIT licence', 'replicad_single.wasm']) {
      const href = await dialog.getByRole('link', { name }).getAttribute('href');
      const res = await page.request.get(href!);
      expect(res.status(), name).toBe(200);
    }
    await expect(dialog.getByRole('link', { name: 'replicad v1.2.1' })).toHaveAttribute('href', /5e4ad9bb5a35bb9ae0571e91c25fa1897ba0570c\/packages\/replicad-opencascadejs$/);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test('selects a plane from the model tree, and a click on empty space clears it', async ({ page }) => {
    const errors = watchErrors(page);
    await openStudio(page);
    const properties = page.getByRole('complementary', { name: 'Properties' });

    await page.locator('[data-datum="plane-xz"]').click();
    await expect(page.locator('[data-datum="plane-xz"]')).toHaveAttribute('aria-current', 'true');
    await expect(properties.getByRole('heading', { name: 'XZ plane' })).toBeVisible();
    await expect(properties).toContainText('−Y');
    await expect(page.getByText('Selected: XZ plane')).toBeVisible();

    // Sky above the model: nothing there to pick.
    const empty = await viewPoint(page, 0, -330);
    await page.mouse.click(empty.x, empty.y);
    await expect(properties.getByRole('heading', { name: 'Untitled project' })).toBeVisible();

    await page.locator('[data-datum="plane-xy"]').click();
    await page.keyboard.press('Escape');
    await expect(page.getByText('Selected: nothing')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('a click on a plane in the 3D view selects it; a drag does not', async ({ page }) => {
    const errors = watchErrors(page);
    await openStudio(page);
    // From the top, the XY plane faces the camera and the other two are edge-on.
    await page.locator('[data-view="top"]').click();
    const onPlane = await viewPoint(page, 80, -80);
    await page.mouse.click(onPlane.x, onPlane.y);
    await expect(page.locator('[data-datum="plane-xy"]')).toHaveAttribute('aria-current', 'true');

    // An orbit that ends over empty space must not clear the selection.
    const start = await viewPoint(page, 0, -330);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 120, start.y + 10, { steps: 6 });
    await page.mouse.up();
    await expect(page.locator('[data-datum="plane-xy"]')).toHaveAttribute('aria-current', 'true');

    // Hiding the selected plane drops the selection.
    await page.getByRole('button', { name: 'Hide XY plane' }).click();
    await expect(page.getByText('Selected: nothing')).toBeVisible();
    await expect(page.locator('[data-datum="plane-xy"]')).toBeDisabled();
    expect(errors).toEqual([]);
  });

  test('the pointer reading snaps to the grid, and grid spacing is checked', async ({ page }) => {
    const errors = watchErrors(page);
    await openStudio(page);
    await page.locator('[data-view="top"]').click();

    const p = await viewPoint(page, 90, -70);
    await page.mouse.move(p.x, p.y);
    await expect.poll(() => readCursor(page)).not.toBeNull();
    const at100 = await readCursor(page);
    expect(at100!.x % 100).toBe(0);
    expect(at100!.y % 100).toBe(0);
    expect(at100!.x).toBeGreaterThan(0);
    expect(at100!.y).toBeGreaterThan(0);

    await page.locator('[data-tool="settings"]').click();
    const dialog = page.getByRole('dialog', { name: 'Workspace settings' });
    const spacing = dialog.getByLabel('Grid spacing');

    await spacing.fill('0');
    await spacing.press('Enter');
    await expect(dialog.getByRole('alert')).toHaveText('A length must be more than 0 mm.');
    await spacing.fill('12,5');
    await spacing.press('Enter');
    await expect(dialog.getByRole('alert')).toContainText('Use a dot for decimals');
    await expect(page.getByTestId('cad-grid-status')).toHaveText('Grid 100 mm · Snap on');

    await spacing.fill('0.5 m');
    await spacing.press('Enter');
    await expect(page.getByTestId('cad-grid-status')).toHaveText('Grid 500 mm · Snap on');
    await expect(spacing).toHaveValue('500');

    // Escape throws away what was typed: the field goes back to the value in use.
    await spacing.fill('7777');
    await spacing.press('Escape');
    await expect(spacing).toHaveValue('500');
    await expect(page.getByTestId('cad-grid-status')).toHaveText('Grid 500 mm · Snap on');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    await page.mouse.move(p.x + 3, p.y + 3);
    await page.mouse.move(p.x, p.y);
    await expect.poll(async () => (await readCursor(page))?.x).toBeDefined();
    const at500 = await readCursor(page);
    expect(at500!.x % 500).toBe(0);
    expect(at500!.y % 500).toBe(0);
    expect(errors).toEqual([]);
  });

  test('view toggles, standard views and panels work from the toolbar and keyboard', async ({ page }) => {
    const errors = watchErrors(page);
    await openStudio(page);
    const grid = page.locator('[data-tool="grid"]');
    await expect(grid).toHaveAttribute('aria-pressed', 'true');
    await grid.click();
    await expect(grid).toHaveAttribute('aria-pressed', 'false');
    await page.locator(VIEWPORT).click({ position: { x: 20, y: 120 } });
    await page.keyboard.press('g');
    await expect(grid).toHaveAttribute('aria-pressed', 'true');

    const axes = page.locator('[data-tool="axes"]');
    await axes.click();
    await expect(axes).toHaveAttribute('aria-pressed', 'false');

    for (const key of ['f', 'i', 't']) await page.keyboard.press(key);
    for (const view of ['iso', 'top', 'front', 'right']) await page.locator(`[data-view="${view}"]`).click();
    await page.locator('[data-tool="fit"]').click();

    const tree = page.getByRole('navigation', { name: 'Model tree' });
    await page.getByRole('button', { name: 'Model tree', exact: true }).click();
    await expect(tree).toBeHidden();
    await page.getByRole('button', { name: 'Model tree', exact: true }).click();
    await expect(tree).toBeVisible();
    await expect(page.locator(`${VIEWPORT} canvas`)).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test.describe('KashForge on a phone', () => {
  test.use({ viewport: { width: 400, height: 820 } });

  test('panels start closed and open over the 3D view', async ({ page }) => {
    const errors = watchErrors(page);
    await openStudio(page);
    const tree = page.getByRole('navigation', { name: 'Model tree' });
    await expect(tree).toBeHidden();
    await page.getByRole('button', { name: 'Model tree', exact: true }).click();
    await expect(tree).toBeVisible();
    await tree.getByRole('button', { name: 'Hide model tree' }).click();
    await expect(tree).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  });
});

test('the existing /studio designer still opens, and links to KashForge', async ({ page }) => {
  const errors = watchErrors(page);
  const response = await page.goto('/studio');
  expect(response?.status()).toBe(200);
  await expect(page.getByText(/Enter validated dimensions/)).toBeVisible({ timeout: 60_000 });
  expect(errors.filter((e) => e.startsWith('pageerror'))).toEqual([]);

  await page.getByRole('link', { name: /Open KashForge/ }).click();
  await expect(page).toHaveURL(/\/studio\/cad$/);
  await expect(page.getByRole('toolbar', { name: 'Modelling tools' })).toBeVisible({ timeout: 60_000 });
});
