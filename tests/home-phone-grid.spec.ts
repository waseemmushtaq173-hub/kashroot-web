/**
 * The home page on a phone is a tidy grid: pieces of the same kind are the same size and line up, whatever the length of
 * their words.
 *   The three tool tiles: icons at the same height, names in a box of the same height (a short name leaves the same room).
 *   The portal tiles: two across; in each row the two tiles are the same height; every name is one line, every description is
 *   two lines tall at most (and the same height on every tile), and every button is one line and the same height.
 *   Every icon on those tiles is the same round badge, one size (34 px on a phone) with one glyph size.
 *   TrueScan's check-type buttons are all the same height; the voice assistant's example questions are all the same width;
 *   the "Use my location" button keeps its words on one line.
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

      const tiles = await page.locator('section[aria-label="KashRoot tools"] article').evaluateAll((els) =>
        els.map((a) => {
          const icon = (a.querySelector('[data-depth]') as HTMLElement).getBoundingClientRect();
          const h2 = (a.querySelector('h2') as HTMLElement).getBoundingClientRect();
          return { name: a.querySelector('h2')!.textContent!.trim(), iconTop: icon.top, nameTop: h2.top, nameHeight: h2.height };
        }),
      );
      expect(tiles).toHaveLength(3);
      for (const t of tiles) {
        expect(near(t.iconTop, tiles[0].iconTop), `${t.name}: icon at the same height as the first tile's`).toBe(true);
        expect(near(t.nameTop, tiles[0].nameTop), `${t.name}: name starts at the same height`).toBe(true);
        expect(near(t.nameHeight, tiles[0].nameHeight), `${t.name}: name box the same height`).toBe(true);
      }

      // Every icon on the page's tiles is the same round badge: one size (a little under 40 px on a phone), one glyph size.
      const icons = await page.evaluate(() =>
        [...document.querySelectorAll('section[aria-label="KashRoot tools"] [data-depth], #portals-heading ~ ul .kr-icon-badge, section[aria-labelledby="portals-heading"] ul .kr-icon-badge')].map((b) => {
          const r = b.getBoundingClientRect();
          const g = (b.querySelector('svg') as SVGElement).getBoundingClientRect();
          return { w: r.width, h: r.height, gw: g.width, round: getComputedStyle(b).borderRadius };
        }),
      );
      expect(icons.length, 'the three tool icons and the portal icons').toBeGreaterThanOrEqual(11);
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

    test('TrueScan buttons, example questions and the location button are tidy', async ({ page }) => {
      test.setTimeout(90_000);
      await open(page);

      const checks = page.getByRole('group', { name: 'Check type' }).getByRole('button');
      await expect(checks).toHaveCount(5);
      const heights = await checks.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
      for (const h of heights) expect(near(h, heights[0]), `every check-type button is ${Math.round(heights[0])} px tall (one is ${Math.round(h)})`).toBe(true);
      expect(heights[0]).toBeGreaterThanOrEqual(44);

      const asks = await page.getByRole('group', { name: 'Try saying' }).getByRole('button').evaluateAll((els) =>
        els.filter((e) => getComputedStyle(e).display !== 'none').map((e) => e.getBoundingClientRect().width),
      );
      expect(asks.length).toBeGreaterThanOrEqual(1);
      for (const w of asks) expect(near(w, asks[0]), 'the example questions are one width, a tidy list').toBe(true);

      const locate = page.getByRole('button', { name: 'Use my location' });
      const box = (await locate.boundingBox())!;
      expect(box.height, '"Use my location" stays on one line').toBeLessThan(52);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      const list = (await page.getByLabel('Your state').boundingBox())!;
      expect(list.x + list.width).toBeLessThanOrEqual(width);

      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 'no sideways scroll').toBeLessThanOrEqual(0);
    });
  });
}
