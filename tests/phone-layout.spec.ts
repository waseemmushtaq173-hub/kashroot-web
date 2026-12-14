/**
 * A phone gets the page at its own width, not a desktop page shrunk to fit: text is the size it is written, nothing is zoomed,
 * and the home page's six tool tiles and the portals are small tiles (the six three across, the portals four across).
 * A browser test: needs a server started with KR_TEST_PAGES=1 (KR_BASE_URL says where).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

test('the page is laid out at the phone\'s own width, not 800 px wide', () => {
  const layout = readFileSync(join(process.cwd(), 'src/app/layout.tsx'), 'utf8');
  expect(layout).toContain('width: "device-width"');
  expect(layout).toContain('initialScale: 1');
  expect(layout).not.toMatch(/width:\s*800/);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

  test('the home page: the six tiles sit three across with text a phone can read', async ({ page }) => {
    await page.goto('/', { waitUntil: 'load' });
    expect(await page.evaluate(() => ({ w: innerWidth, scale: visualViewport?.scale }))).toEqual({ w: 390, scale: 1 });
    const tiles = page.getByLabel('KashRoot tools').locator('> li > a');
    await expect(tiles).toHaveCount(6);
    const boxes = await tiles.evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width }; }));
    // Two rows of three, left to right, each about a third of the screen.
    expect(Math.abs(boxes[0].y - boxes[2].y)).toBeLessThan(3);
    expect(boxes[3].y).toBeGreaterThan(boxes[0].y + 40);
    expect(boxes[0].x).toBeLessThan(boxes[1].x);
    expect(boxes[1].x).toBeLessThan(boxes[2].x);
    for (const b of boxes) expect(b.w).toBeLessThan(135);
    // Small, but readable without zooming: no tile text under 11 px.
    const sizes = await tiles.evaluateAll((els) => els.map((e) => parseFloat(getComputedStyle(e.querySelector('span.line-clamp-2') as Element).fontSize)));
    for (const px of sizes) expect(px).toBeGreaterThanOrEqual(11);
    await expect(tiles.first()).toHaveAccessibleName(/Mandi Rates/);
    // Nothing runs off the screen sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  });

  test('the portals are small boxes, four across, each a logo and a name', async ({ page }) => {
    await page.goto('/', { waitUntil: 'load' });
    const grid = page.getByRole('list', { name: 'KashRoot portals' });
    await grid.scrollIntoViewIfNeeded();
    const tiles = grid.locator('> li > a');
    expect(await tiles.count()).toBeGreaterThanOrEqual(8);
    const boxes = await tiles.evaluateAll((els) => els.slice(0, 5).map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y + scrollY, w: r.width }; }));
    // Four to a row: the first four share a top, the fifth starts the next row.
    for (const b of boxes.slice(1, 4)) expect(Math.abs(b.y - boxes[0].y)).toBeLessThan(3);
    expect(boxes[4].y).toBeGreaterThan(boxes[0].y + 40);
    for (const b of boxes) expect(b.w).toBeLessThan(100);
    await expect(tiles.first()).toHaveAccessibleName(/^Farmer/);
  });

  test('other pages fit the phone without sideways scrolling', async ({ page }) => {
    for (const path of ['/login', '/compare-prices', '/mandi-weather', '/supplies/tester', '/escrow', '/support', '/tracking', '/test-pages/shell']) {
      await page.goto(path, { waitUntil: 'load' });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${path} scrolls sideways`).toBeLessThanOrEqual(1);
    }
  });
});

test.describe('on a large screen', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('the six tiles sit in one row', async ({ page }) => {
    await page.goto('/', { waitUntil: 'load' });
    const tiles = page.getByLabel('KashRoot tools').locator('> li > a');
    await expect(tiles).toHaveCount(6);
    const ys = await tiles.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().y));
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(3);
  });
});
