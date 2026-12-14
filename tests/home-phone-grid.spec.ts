/**
 * The home page on a phone is a tidy grid: pieces of the same kind are the same size and line up, whatever the length of
 * their words.
 *   The six drawn tool tiles: three across, pictures the same size and at the same height in each row.
 *   The portals: small boxes four across (two rows of four), the same height in a row, each a logo and its name only (no
 *   description, no button); every logo the same size (46 px on a phone) with one glyph size, every name two lines at most.
 *   TrueScan is a tile on the home page (its checker is on its own page, where its check-type buttons are all the same height);
 *   the voice assistant opens from the bottom bar with no example questions.
 * Needs a server (KR_BASE_URL says where).
 */
import { expect, test, type Page } from '@playwright/test';

async function open(page: Page) {
  await page.route('**/api/supabase/**', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/weather**', (route) => route.fulfill({ status: 503, json: { error: 'not in this test' } }));
  await page.route('**/api/v1/weather**', (route) => route.fulfill({ status: 503, json: { error: 'not in this test' } }));
  await page.goto('/', { waitUntil: 'load' });
  await page.waitForTimeout(1500);
}

const near = (a: number, b: number, by = 1) => Math.abs(a - b) <= by;

for (const width of [320, 360, 390, 412]) {
  test.describe(`${width} px`, () => {
    test.use({ viewport: { width, height: 800 }, isMobile: true, hasTouch: true });

    test('the tool tiles and the portal boxes line up', async ({ page }) => {
      test.setTimeout(90_000);
      await open(page);

      // The six drawn tiles: three across, and in each row the pictures and the names start at the same height.
      const tiles = await page.locator('ul[aria-label="KashRoot tools"] > li > a').evaluateAll((els) =>
        els.map((a) => {
          const art = (a.querySelector('svg') as SVGElement).getBoundingClientRect();
          const name = [...a.querySelectorAll('span')].find((s) => s.className === 'line-clamp-2') as HTMLElement;
          return { name: name.textContent!.trim(), top: a.getBoundingClientRect().top, artTop: art.top, artWidth: art.width };
        }),
      );
      expect(tiles).toHaveLength(6);
      for (const row of [tiles.slice(0, 3), tiles.slice(3)]) {
        for (const t of row) {
          expect(near(t.top, row[0].top), `${t.name}: in the same row as ${row[0].name}`).toBe(true);
          expect(near(t.artTop, row[0].artTop), `${t.name}: picture at the same height`).toBe(true);
          expect(near(t.artWidth, row[0].artWidth), `${t.name}: picture the same size`).toBe(true);
        }
      }

      // The portals: small boxes, four across (two rows of four), each a logo and a name, nothing more.
      const grid = page.getByRole('list', { name: 'KashRoot portals' });
      await grid.scrollIntoViewIfNeeded();
      const boxes = await grid.locator('> li > a').evaluateAll((links) =>
        links.map((a) => {
          const r = a.getBoundingClientRect();
          const logo = (a.querySelector('.kr-app-icon') as HTMLElement).getBoundingClientRect();
          const glyph = (a.querySelector('.kr-app-icon svg') as SVGElement).getBoundingClientRect();
          const name = a.querySelector('.line-clamp-2') as HTMLElement;
          return {
            name: name.textContent!.trim(),
            top: r.top + scrollY,
            width: r.width,
            height: r.height,
            logo: { w: logo.width, h: logo.height, top: logo.top + scrollY },
            glyph: glyph.width,
            nameLines: name.getBoundingClientRect().height / parseFloat(getComputedStyle(name).lineHeight),
            nameInside: name.getBoundingClientRect().right <= r.right + 0.5 && name.getBoundingClientRect().left >= r.left - 0.5,
            // What shows (the words for screen readers aside).
            seenText: (() => { const c = a.cloneNode(true) as HTMLElement; c.querySelectorAll('.sr-only').forEach((e) => e.remove()); return c.textContent!.trim(); })(),
          };
        }),
      );
      expect(boxes.length, 'the eight portals').toBeGreaterThanOrEqual(8);
      for (const row of [boxes.slice(0, 4), boxes.slice(4, 8)]) {
        for (const b of row) {
          expect(near(b.top, row[0].top), `${b.name}: in the same row as ${row[0].name}`).toBe(true);
          expect(near(b.height, row[0].height), `${b.name}: the same height as ${row[0].name}`).toBe(true);
          expect(near(b.logo.top, row[0].logo.top), `${b.name}: logo at the same height`).toBe(true);
        }
      }
      expect(boxes[4].top, 'four to a row: the fifth starts the second row').toBeGreaterThan(boxes[0].top + 40);
      for (const b of boxes) {
        expect(b.width, `${b.name}: a small box`).toBeLessThan(width / 3);
        expect(b.height, `${b.name}: 44 px or taller to tap`).toBeGreaterThanOrEqual(44);
        expect(near(b.logo.w, boxes[0].logo.w, 0.5) && near(b.logo.h, boxes[0].logo.h, 0.5), `${b.name}: every logo the same size`).toBe(true);
        expect(near(b.glyph, boxes[0].glyph, 0.5), `${b.name}: every glyph the same size`).toBe(true);
        expect(b.nameLines, `${b.name}: two lines at most`).toBeLessThan(2.5);
        expect(b.nameInside, `${b.name}: the name stays inside its box`).toBe(true);
        expect(b.seenText, `${b.name}: only the name shows, no description or button`).toBe(b.name);
      }
      expect(boxes[0].logo.w).toBeGreaterThanOrEqual(40);
      expect(boxes[0].logo.w).toBeLessThanOrEqual(50);
    });

    test('the voice assistant opens tidy from the bar, and TrueScan is a tile here with its buttons tidy on its own page', async ({ page }) => {
      test.setTimeout(90_000);
      await open(page);

      // The voice assistant opens from the bottom bar's microphone: no example questions, nothing cut off.
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 'no sideways scroll').toBeLessThanOrEqual(0);
      await page.locator('[data-bottom-bar]').getByRole('button', { name: 'Ask by voice' }).click();
      const voice = page.getByRole('dialog');
      await expect(voice).toBeVisible();
      await expect(voice.getByRole('group', { name: 'Try saying' })).toHaveCount(0);
      const vb = (await voice.boundingBox())!;
      expect(vb.x + vb.width).toBeLessThanOrEqual(width);
      await page.keyboard.press('Escape');

      // TrueScan: a tile on the home page, not a second copy of the checker under it.
      await expect(page.getByLabel('KashRoot tools').getByRole('link', { name: /TrueScan Check/ })).toBeVisible();
      await expect(page.locator('#truescan-text')).toHaveCount(0);

      await page.goto('/supplies/tester', { waitUntil: 'load' });
      const checks = page.getByRole('group', { name: 'Check type' }).getByRole('button');
      await expect(checks).toHaveCount(5);
      const heights = await checks.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
      for (const h of heights) expect(near(h, heights[0]), `every check-type button is ${Math.round(heights[0])} px tall (one is ${Math.round(h)})`).toBe(true);
      expect(heights[0]).toBeGreaterThanOrEqual(44);
    });
  });
}
