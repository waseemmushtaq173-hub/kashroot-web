/**
 * The home page on a phone is a tidy grid: pieces of the same kind are the same size and line up, whatever the length of
 * their words.
 *   The six drawn tool tiles: three across, pictures the same size and at the same height in each row.
 *   The portal tiles: two across; in each row the two tiles are the same height; every name is one line, every description is
 *   two lines tall at most (and the same height on every tile), and every button is one line and the same height.
 *   Every icon on those tiles is the same round badge, one size (34 px on a phone) with one glyph size.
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

    test('the tool tiles and the portal tiles line up', async ({ page }) => {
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

      // Every icon on the portal tiles is the same round badge: one size (a little under 40 px on a phone), one glyph size.
      const icons = await page.evaluate(() =>
        [...document.querySelectorAll('section[aria-labelledby="portals-heading"] ul .kr-icon-badge')].map((b) => {
          const r = b.getBoundingClientRect();
          const g = (b.querySelector('svg') as SVGElement).getBoundingClientRect();
          return { w: r.width, h: r.height, gw: g.width, round: getComputedStyle(b).borderRadius };
        }),
      );
      expect(icons.length, 'the portal icons').toBeGreaterThanOrEqual(8);
      for (const i of icons) {
        expect(near(i.w, icons[0].w, 0.5) && near(i.h, icons[0].h, 0.5), `every icon ${Math.round(icons[0].w)} px (one is ${Math.round(i.w)}×${Math.round(i.h)})`).toBe(true);
        expect(near(i.gw, icons[0].gw, 0.5), 'every glyph the same size').toBe(true);
        expect(i.round, 'round').toBe('9999px');
      }
      expect(icons[0].w).toBeGreaterThanOrEqual(32);
      expect(icons[0].w).toBeLessThanOrEqual(36);

      const grid = page.locator('#portals-heading').locator('xpath=ancestor::section[1]').locator('ul').first();
      await grid.scrollIntoViewIfNeeded();
      const cards = await grid.locator('> li').evaluateAll((lis) =>
        lis.map((li) => {
          const a = li.querySelector('a') as HTMLElement;
          const r = a.getBoundingClientRect();
          const [, name, purpose, cta] = [...a.children].filter((c) => getComputedStyle(c).display !== 'none' && (c as HTMLElement).getBoundingClientRect().height > 1) as HTMLElement[];
          const lh = (el: HTMLElement) => parseFloat(getComputedStyle(el).lineHeight);
          return {
            top: r.top + scrollY,
            height: r.height,
            name: name.textContent!.trim(),
            nameLines: name.getBoundingClientRect().height / lh(name),
            purposeHeight: purpose.getBoundingClientRect().height,
            purposeLines: purpose.getBoundingClientRect().height / lh(purpose),
            ctaHeight: cta.getBoundingClientRect().height,
            ctaText: cta.innerText.trim(),
            ctaOverflow: cta.scrollWidth - cta.clientWidth,
          };
        }),
      );
      expect(cards.length).toBeGreaterThanOrEqual(8);
      for (let i = 0; i + 1 < cards.length; i += 2) {
        expect(near(cards[i].top, cards[i + 1].top), `${cards[i].name} and ${cards[i + 1].name} share a row`).toBe(true);
        expect(near(cards[i].height, cards[i + 1].height), `${cards[i].name} and ${cards[i + 1].name} are the same height`).toBe(true);
      }
      for (const c of cards) {
        expect(c.nameLines, `${c.name}: the name is one line`).toBeLessThan(1.5);
        expect(c.purposeLines, `${c.name}: the description is two lines at most`).toBeLessThan(2.5);
        expect(near(c.purposeHeight, cards[0].purposeHeight), `${c.name}: the description takes the same room as the others`).toBe(true);
        expect(near(c.ctaHeight, cards[0].ctaHeight), `${c.name} / ${c.ctaText}: the button is the same height as the others`).toBe(true);
        expect(c.ctaHeight, `${c.name} / ${c.ctaText}: the button is one line, 44 px or taller`).toBeLessThan(56);
        expect(c.ctaHeight).toBeGreaterThanOrEqual(44);
        expect(c.ctaOverflow, `${c.name} / ${c.ctaText}: nothing runs past the button`).toBeLessThanOrEqual(0);
      }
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
