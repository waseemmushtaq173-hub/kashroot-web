/**
 * The React Three Fiber cold store (r3f/ColdStoreFiber, the first step of the 3D migration), behind its switch.
 *   Classic unless switched: `?engine=r3f` turns the new view on and the device remembers it; `?engine=classic` turns it off.
 *   It draws exactly the store the owner typed: as many chambers and places as the scene built from the same draft.
 *   A tap on a free place chooses it (the booking bar then says "Book & pay now · ₹…"); a second tap on it takes it off.
 *   Going to the Drawing and back frees the view and builds it again without an error.
 * Needs a server started with KR_TEST_PAGES=1 (KR_BASE_URL says where).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { buildScene } from '@/components/rental/three/storeScene';
import { previewChambers, storeModel, type StoreDraft } from '@/lib/coldStore';

const draft = JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures/cold-store-draft.json'), 'utf8')) as StoreDraft;
const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

/** What the scene built from the same draft holds: the numbers the view must show. */
function expected() {
  const model = storeModel(draft);
  const scene = buildScene(previewChambers(model, 'test'), model.building);
  return { chambers: scene.chambers.length, places: scene.chambers.reduce((n, c) => n + c.floors.reduce((m, f) => m + f.places.length, 0), 0) };
}

async function open(page: Page, query: string) {
  await page.route('**/api/supabase/**', (route) => route.fulfill(json([])));
  await page.goto('/test-pages/cold-store?view=owner');
  await page.evaluate((d) => localStorage.setItem('kr_cold_wizard:test-owner:new', JSON.stringify(d)), draft);
  await page.goto(`/test-pages/booking${query}`);
  await page.getByText('3D view', { exact: true }).first().click();
}

async function drawn(page: Page) {
  const view = page.getByTestId('store-fiber');
  await expect(view).toBeVisible({ timeout: 90_000 });
  await expect(view).toHaveAttribute('data-ready', 'true', { timeout: 120_000 });
  return view;
}

test.describe('the React Three Fiber cold store', () => {
  test.use({ viewport: { width: 1280, height: 1100 } });

  test('is off unless switched on, and the device remembers the switch', async ({ page }) => {
    test.setTimeout(240_000);
    await open(page, '');
    await expect(page.locator('canvas').first()).toBeVisible({ timeout: 90_000 });
    await expect(page.getByTestId('store-fiber')).toHaveCount(0);

    await open(page, '?engine=r3f');
    await drawn(page);
    // The same device, no switch in the address: still the new view.
    await open(page, '');
    await drawn(page);
    // Switched off again.
    await open(page, '?engine=classic');
    await expect(page.locator('canvas').first()).toBeVisible({ timeout: 90_000 });
    await expect(page.getByTestId('store-fiber')).toHaveCount(0);
  });

  test('draws the owner’s store, and a tap on a free place chooses it', async ({ page }) => {
    test.setTimeout(240_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await open(page, '?engine=r3f');
    const view = await drawn(page);
    const want = expected();
    expect(want.places, 'the fixture has places').toBeGreaterThan(0);
    await expect(view).toHaveAttribute('data-chambers', String(want.chambers));
    await expect(view).toHaveAttribute('data-places', String(want.places));

    // Where a tap lands on a free place (the view aims the same ray a tap uses), then the tap itself.
    await expect(view).toHaveAttribute('data-probe', /^\d\.\d+,\d\.\d+$/, { timeout: 30_000 });
    const [fx, fy] = (await view.getAttribute('data-probe'))!.split(',').map(Number);
    const box = (await view.boundingBox())!;
    await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
    await expect(page.getByTestId('next-confirm')).toContainText(/Book & pay now · ₹/);
    await expect(page.getByText(/^1 place/)).toBeVisible();

    // The same place again: taken off.
    await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
    await expect(page.getByTestId('next-confirm')).toHaveCount(0);

    // To the Drawing and back: the view is freed and built again.
    await page.getByText('Drawing', { exact: true }).first().click();
    await expect(page.getByTestId('store-fiber')).toHaveCount(0);
    await page.getByText('3D view', { exact: true }).first().click();
    await drawn(page);
    expect(errors, 'no page errors').toEqual([]);
  });
});
