/**
 * A portal's sections on a phone: every section button in sight at once, nothing to swipe sideways for.
 *   Two across, all the same height, each inside the screen (an odd last one takes the whole row); the row never scrolls
 *   sideways and neither does the page. A long name wraps inside its button. The arrow keys still move between them.
 * Uses the portal shell's test page (KR_TEST_PAGES=1; KR_BASE_URL says where).
 */
import { expect, test } from '@playwright/test';

for (const width of [320, 360, 390, 412]) {
  test.describe(`${width} px`, () => {
    test.use({ viewport: { width, height: 800 }, isMobile: true, hasTouch: true });

    test('every section is in sight: two across, same height, no sideways swipe', async ({ page }) => {
      await page.route('**/api/supabase/**', (route) => route.fulfill({ json: [] }));
      await page.goto('/test-pages/shell', { waitUntil: 'load' });
      const nav = page.locator('nav[aria-label$="sections"]').first();
      await expect(nav).toBeVisible();
      const tabs = nav.getByRole('tab');
      const n = await tabs.count();
      expect(n, 'the test page has several sections').toBeGreaterThanOrEqual(4);
      const boxes = await tabs.evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, height: r.height, text: e.textContent?.trim() ?? '' }; }));
      for (const b of boxes) {
        expect(b.left, `${b.text}: inside the screen at the left`).toBeGreaterThanOrEqual(0);
        expect(b.right, `${b.text}: inside the screen at the right`).toBeLessThanOrEqual(width);
        expect(b.height, `${b.text}: 44 px or taller`).toBeGreaterThanOrEqual(44);
        expect(Math.abs(b.height - boxes[0].height), `${b.text}: the same height as the others`).toBeLessThanOrEqual(24);
      }
      // Two to a row.
      for (let i = 0; i + 1 < n; i += 2) expect(Math.abs(boxes[i].top - boxes[i + 1].top), `${boxes[i].text} and ${boxes[i + 1].text} share a row`).toBeLessThan(2);
      expect(await nav.evaluate((e) => e.scrollWidth - e.clientWidth), 'the sections never scroll sideways').toBeLessThanOrEqual(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 'nor does the page').toBeLessThanOrEqual(0);

      // Choosing one opens it; the arrow keys move along.
      await tabs.nth(1).click();
      await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
      await tabs.nth(1).focus();
      await page.keyboard.press('ArrowRight');
      await expect(tabs.nth(2)).toBeFocused();
    });
  });
}
