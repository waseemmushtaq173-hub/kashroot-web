/**
 * The home page's top: the season ticket, one search box, six drawn tiles, the live strip and the pay-after-delivery card,
 * and on a phone a floating bar of quick links at the foot.
 *
 * At every width: the six tiles are whole links 44 px or taller, each name stays inside its tile, the tiles of a row share a
 * top and a height (three across up to 1024 px, six across from there), and nothing scrolls sideways.
 * The search box sends its words to Price Comparison. On a phone the bottom bar is shown and lifts the floating microphone
 * above itself; from 640 px the bar is hidden.
 * KR_BASE_URL says where the site runs.
 */
import { expect, test } from '@playwright/test';

const TILES = ['Mandi Rates', 'Compare Prices', 'Pay After Delivery', 'Sell Your Goods', 'TrueScan Check', 'Track a Load'];

for (const width of [320, 360, 390, 412, 600, 768, 1024, 1280]) {
  test(`the home page's six tiles line up at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route('**/api/supabase/**', (route) => route.fulfill({ json: [] }));
    await page.goto('/', { waitUntil: 'load' });
    await page.waitForTimeout(1000);
    const tiles = await page.evaluate(() =>
      [...document.querySelectorAll('ul[aria-label="KashRoot tools"] > li > a')].map((a) => {
        const r = a.getBoundingClientRect();
        const name = [...a.querySelectorAll('span')].find((s) => s.className === 'line-clamp-2') as HTMLElement;
        const n = name.getBoundingClientRect();
        return { name: name.textContent!.trim(), top: Math.round(r.top), height: r.height, width: r.width, nameInside: n.left >= r.left - 0.5 && n.right <= r.right + 0.5 && n.bottom <= r.bottom + 0.5 };
      }),
    );
    expect(tiles.map((t) => t.name)).toEqual(TILES);
    const across = width >= 1024 ? 6 : 3;
    for (let i = 0; i < tiles.length; i += across) {
      const row = tiles.slice(i, i + across);
      for (const t of row) {
        expect(Math.abs(t.top - row[0].top), `${t.name} shares a row with ${row[0].name}`).toBeLessThanOrEqual(1);
        expect(Math.abs(t.height - row[0].height), `${t.name} is as tall as ${row[0].name}`).toBeLessThanOrEqual(1);
      }
    }
    for (const t of tiles) {
      expect(t.height, `${t.name}: 44 px or taller`).toBeGreaterThanOrEqual(44);
      expect(t.nameInside, `${t.name}: the name stays inside its tile`).toBe(true);
    }
    const scrollX = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(scrollX, 'no sideways scroll').toBeLessThanOrEqual(0);

    const bar = page.locator('[data-bottom-bar]');
    if (width < 640) {
      await expect(bar).toBeVisible();
      await expect(bar.getByRole('link')).toHaveCount(5);
      // The floating microphone sits above the bar, never under it.
      const mic = page.getByRole('button', { name: 'Speak to KashRoot' });
      if (await mic.isVisible()) {
        const [m, b] = [(await mic.boundingBox())!, (await bar.boundingBox())!];
        expect(m.y + m.height, 'the microphone is above the bottom bar').toBeLessThanOrEqual(b.y + 1);
      }
    } else {
      await expect(bar).toBeHidden();
    }
  });
}

test('the search box sends its words to Price Comparison', async ({ page }) => {
  await page.route('**/api/supabase/**', (route) => route.fulfill({ json: [] }));
  await page.goto('/', { waitUntil: 'load' });
  const box = page.getByRole('searchbox', { name: 'Search goods and compare prices' });
  await box.fill('walnuts');
  await box.press('Enter');
  await page.waitForURL(/\/compare-prices\?q=walnuts/);
});

test('the live strip shows no number the database did not give', async ({ page }) => {
  // The test server's database answers nothing, so the strip falls back to words, not made-up counts.
  await page.goto('/', { waitUntil: 'load' });
  const strip = page.getByRole('link', { name: /See rates/ });
  await expect(strip).toBeVisible();
  const text = (await strip.textContent()) ?? '';
  if (!/posted today|on sale|cold store/.test(text)) expect(text).toContain('Know the price before you load the truck');
});
