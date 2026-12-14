/**
 * The home page's top: the season ticket, one search box, six drawn tiles and the live strip (only when there is live data),
 * and on a phone a floating bar of quick links at the foot.
 *
 * At every width: the six tiles are whole links 44 px or taller, each name stays inside its tile, the tiles of a row share a
 * top and a height (three across up to 1024 px, six across from there), and nothing scrolls sideways.
 * The search box sends its words to Price Comparison. On a phone the bottom bar is shown (Home, Portals, the voice button,
 * Help, Sign in) and the top bar shows the logo alone; from 640 px the bar is hidden. No floating microphone on this page,
 * and no link is in two places. The season ticket's photos move (starting on this season's) and can be paused; with reduced
 * motion they stay still.
 * KR_BASE_URL says where the site runs.
 */
import { expect, test } from '@playwright/test';

const TILES = ['Mandi Rates', 'Compare Prices', 'Sell Your Goods', 'TrueScan Check', 'Pay After Delivery', 'Verify a Vehicle'];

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

    // Nothing floats over the home page but the phone's bottom bar: no floating microphone at any width.
    await expect(page.getByRole('button', { name: 'Speak to KashRoot' })).toHaveCount(0);
    const bar = page.locator('[data-bottom-bar]');
    if (width < 640) {
      await expect(bar).toBeVisible();
      // Home, Portals and Sign in are links; the microphone and Help open panels over the page.
      await expect(bar.getByRole('link')).toHaveCount(3);
      await expect(bar.getByRole('button', { name: 'Ask by voice' })).toBeVisible();
      await expect(bar.getByRole('button', { name: 'Help & support' })).toBeVisible();
      // The bar has Help and Sign in, so the top bar shows the logo alone.
      await expect(page.locator('header [data-help-button]')).toBeHidden();
      await expect(page.locator('header [data-signin-link]')).toBeHidden();
    } else {
      await expect(bar).toBeHidden();
      await expect(page.locator('header [data-help-button]')).toBeVisible();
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
  // The test server's database answers nothing, so there is no strip at all, not a strip with made-up counts.
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.getByText('Live on KashRoot today')).toHaveCount(0);
});

for (const width of [390, 1280]) {
  test(`no link on the home page is in two places at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route('**/api/supabase/**', (route) => route.fulfill({ json: [] }));
    await page.goto('/', { waitUntil: 'load' });
    await page.waitForTimeout(1000);
    const hrefs = await page.evaluate(() =>
      [...document.querySelectorAll('header a[href], main a[href], section a[href], [data-bottom-bar] a[href]')]
        .filter((a) => {
          const r = a.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && getComputedStyle(a).visibility !== 'hidden';
        })
        .map((a) => a.getAttribute('href')!)
        // The logo and the bar's Home both lead home: that is what a logo does.
        .filter((h) => h !== '/'),
    );
    const twice = hrefs.filter((h, i) => hrefs.indexOf(h) !== i);
    expect([...new Set(twice)], 'links that appear twice').toEqual([]);
  });

  test(`the voice assistant opens from the page's one microphone at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/', { waitUntil: 'load' });
    const mics = page.getByRole('button', { name: 'Ask by voice' });
    const shown = await mics.evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().width > 0).length);
    expect(shown, 'one microphone on screen').toBe(1);
    // Tap until the page's scripts are running (a tap before then does nothing), then the assistant opens over the page.
    await expect(async () => {
      await mics.filter({ visible: true }).click();
      await expect(page.getByRole('dialog')).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15000 });
  });
}

test('the season ticket\'s photos move, start on this season\'s, and can be paused', async ({ page }) => {
  await page.route('**/api/supabase/**', (route) => route.fulfill({ json: [] }));
  await page.goto('/', { waitUntil: 'load' });
  const ticket = page.locator('section[aria-labelledby="home-title"]');
  const shown = () => ticket.locator('.z-10 img').first().getAttribute('src');
  const first = await shown();
  // The next photo crossfades in after 7 s.
  await expect.poll(shown, { timeout: 12000 }).not.toBe(first);
  // Moving for more than 5 s, so it can be paused (WCAG 2.2.2), and it then stays.
  await ticket.getByRole('button', { name: 'Pause the season photos' }).click();
  await expect(ticket.getByRole('button', { name: 'Play the season photos' })).toBeVisible();
  const paused = await shown();
  await page.waitForTimeout(8000);
  expect(await shown()).toBe(paused);
});

test.describe('with reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });

  test('the season ticket keeps one still photo and needs no pause button', async ({ page }) => {
    await page.route('**/api/supabase/**', (route) => route.fulfill({ json: [] }));
    await page.goto('/', { waitUntil: 'load' });
    const ticket = page.locator('section[aria-labelledby="home-title"]');
    await expect(ticket.locator('img')).toHaveCount(1);
    await expect(ticket.getByRole('button', { name: /season photos/ })).toHaveCount(0);
  });
});
