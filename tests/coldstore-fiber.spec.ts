/**
 * The React Three Fiber cold store (r3f/ColdStoreFiber, the first step of the 3D migration), behind its switch.
 *   Classic unless switched: `?engine=r3f` turns the new view on and the device remembers it; `?engine=classic` turns it off.
 *   It draws exactly the store the owner typed: as many chambers and places as the scene built from the same draft.
 *   A tap on a free place chooses it (the booking bar then says "Book & pay now · ₹…"); a second tap on it takes it off. The
 *   view says where to tap when asked (a `kr:probe` event on its box), aiming the same ray a tap uses.
 *   Going to the Drawing and back frees the view and builds it again without an error.
 *   Walking inside (the "Walk inside" tab): you start where the walk rules say (outside the main door, facing in); holding W
 *   walks you forward, and a wall stops you where the same rules (walk/walker) stop a walker; "Go to" a chamber takes you to
 *   its door; a tap on a free place in front of you chooses it, a second tap takes it off; back on the 3D view you look round
 *   from outside again, and walking again starts at the main door.
 * Needs a server started with KR_TEST_PAGES=1 (KR_BASE_URL says where).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { buildScene, startPoint } from '@/components/rental/three/storeScene';
import { canStand, walk, walkWorld } from '@/components/rental/walk/walker';
import { previewChambers, storeModel, type StoreDraft } from '@/lib/coldStore';

const draft = JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures/cold-store-draft.json'), 'utf8')) as StoreDraft;
const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

const sceneOf = () => {
  const model = storeModel(draft);
  return buildScene(previewChambers(model, 'test'), model.building);
};

/** What the scene built from the same draft holds: the numbers the view must show. */
function expected() {
  const scene = sceneOf();
  return { chambers: scene.chambers.length, places: scene.chambers.reduce((n, c) => n + c.floors.reduce((m, f) => m + f.places.length, 0), 0) };
}

/**
 * The walk by the rules alone (walk/walker, nothing in the browser): where a visitor starts, which way they face, and where
 * walking straight on stops them. The test page's store has nothing booked, so no stack stands in the way: only walls.
 */
function walkByTheRules() {
  const scene = sceneOf();
  const world = walkWorld(scene, () => false);
  const st = startPoint(scene);
  const heading = Math.atan2(st.facing.y, st.facing.x);
  const me = { x: st.at.x, y: st.at.y, level: 1, inside: -1 };
  for (let i = 0; i < 5000; i++) {
    const was = { x: me.x, y: me.y };
    walk(world, me, Math.cos(heading) * 0.05, Math.sin(heading) * 0.05);
    if (Math.hypot(me.x - was.x, me.y - was.y) < 1e-6) break;
  }
  return { scene, world, start: st.at, heading, stop: { x: me.x, y: me.y } };
}

async function open(page: Page, query: string, tab = '3D view') {
  await page.route('**/api/supabase/**', (route) => route.fulfill(json([])));
  await page.goto('/test-pages/cold-store?view=owner');
  await page.evaluate((d) => localStorage.setItem('kr_cold_wizard:test-owner:new', JSON.stringify(d)), draft);
  await page.goto(`/test-pages/booking${query}`);
  await page.getByText(tab, { exact: true }).first().click();
}

/** Where the visitor stands, as the view says once they stop: x, y (building metres), floor, heading. */
async function standing(page: Page) {
  const at = (await page.getByTestId('store-fiber').getAttribute('data-walker')) ?? '';
  const [x, y, level, heading] = at.split(',').map(Number);
  return { x, y, level, heading };
}

/** Where a tap lands on a free place the farmer may choose (0–1 across and down the view), or '' (asked with `kr:probe`). */
async function probeOf(page: Page): Promise<string> {
  return page.getByTestId('store-fiber').evaluate((e) => {
    e.dispatchEvent(new Event('kr:probe'));
    return e.getAttribute('data-probe') ?? '';
  });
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
    await expect.poll(() => probeOf(page), { timeout: 30_000 }).toMatch(/^\d\.\d+,\d\.\d+$/);
    const [fx, fy] = (await probeOf(page)).split(',').map(Number);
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

  test('walks inside: from the main door, stopped by a wall, and a free place chosen while walking', async ({ page }) => {
    test.setTimeout(480_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const rules = walkByTheRules();
    expect(Math.hypot(rules.stop.x - rules.start.x, rules.stop.y - rules.start.y), 'the rules let a visitor walk in before a wall stops them').toBeGreaterThan(3);

    await open(page, '?engine=r3f', 'Walk inside');
    const view = await drawn(page);
    await expect(view).toHaveAttribute('data-view', 'walk');
    await expect(view).toHaveAttribute('data-walker', /^-?\d/, { timeout: 30_000 });
    // Where the rules say a walk starts: outside the main door, facing in.
    let me = await standing(page);
    expect(Math.abs(me.x - rules.start.x), 'starts at the main door (across)').toBeLessThan(0.01);
    expect(Math.abs(me.y - rules.start.y), 'starts at the main door (in)').toBeLessThan(0.01);
    expect(Math.abs(me.heading - rules.heading), 'facing in').toBeLessThan(0.01);
    await expect(page.getByText('You are outside the building.')).toBeVisible();

    // Hold W: forward, the way you face, until a wall stops you where the rules stop a walker (however slow this machine
    // draws: the view says where you stand as you go). Pushing on, you stay there: the wall holds.
    await view.focus();
    await page.keyboard.down('w');
    const off = async () => {
      const now = await standing(page);
      return Math.hypot(now.x - rules.stop.x, now.y - rules.stop.y);
    };
    await expect.poll(async () => (await standing(page)).y !== me.y || (await standing(page)).x !== me.x, { timeout: 60_000, message: 'holding W walks you' }).toBe(true);
    const first = await standing(page);
    const ahead = (first.x - me.x) * Math.cos(rules.heading) + (first.y - me.y) * Math.sin(rules.heading);
    const aside = -(first.x - me.x) * Math.sin(rules.heading) + (first.y - me.y) * Math.cos(rules.heading);
    expect(ahead, 'forward').toBeGreaterThan(0);
    expect(Math.abs(aside), 'straight on').toBeLessThan(0.02);
    await expect.poll(off, { timeout: 240_000, intervals: [1000], message: `walks on to the wall, at (${rules.stop.x.toFixed(2)}, ${rules.stop.y.toFixed(2)})` }).toBeLessThan(0.3);
    await page.waitForTimeout(4000);
    await page.keyboard.up('w');
    await page.waitForTimeout(1500);
    me = await standing(page);
    expect(await off(), 'still at the wall after pushing on').toBeLessThan(0.3);
    expect(canStand(rules.world, me, 1, -1), 'never inside a wall').toBe(true);

    // "Go to" the chamber: in front of its door, facing it. Then a tap on a free place chooses it; a second tap takes it off.
    const chamber = rules.scene.chambers[0];
    await page.getByRole('button', { name: `Go to ${chamber.name}` }).click();
    await expect.poll(async () => Math.abs((await standing(page)).heading - Math.atan2(chamber.inward.y, chamber.inward.x)), { timeout: 15_000 }).toBeLessThan(0.01);
    for (let tries = 0; tries < 4 && !(await probeOf(page)); tries++) {
      // Nothing free in sight from the door: a few steps in.
      await view.focus();
      await page.keyboard.down('w');
      await page.waitForTimeout(1500);
      await page.keyboard.up('w');
      await page.waitForTimeout(1500);
    }
    await expect.poll(() => probeOf(page), { timeout: 30_000 }).toMatch(/^\d\.\d+,\d\.\d+$/);
    const [fx, fy] = (await probeOf(page)).split(',').map(Number);
    const box = (await view.boundingBox())!;
    await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
    await expect(page.getByTestId('next-confirm')).toContainText(/Book & pay now · ₹/);
    await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
    await expect(page.getByTestId('next-confirm')).toHaveCount(0);

    // Back to the 3D view: looking round from outside again. Walking again starts at the main door; the Drawing frees the view.
    await page.getByText('3D view', { exact: true }).first().click();
    await expect(view).toHaveAttribute('data-view', 'orbit');
    await expect(page.getByRole('button', { name: 'Back to the main door' })).toHaveCount(0);
    await page.getByText('Walk inside', { exact: true }).first().click();
    await expect(view).toHaveAttribute('data-view', 'walk');
    await expect.poll(async () => { const again = await standing(page); return Math.hypot(again.x - rules.start.x, again.y - rules.start.y); }, { timeout: 15_000 }).toBeLessThan(0.01);
    await page.getByText('Drawing', { exact: true }).first().click();
    await expect(page.getByTestId('store-fiber')).toHaveCount(0);
    expect(errors, 'no page errors').toEqual([]);
  });
});
