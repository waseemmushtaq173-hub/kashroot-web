/**
 * What people type reaches the server (20261203000000_saved_on_server.sql, lib/db/saved, lib/db/dealer): a dealer's stock list
 * and licence files, the season planner, and what a phone kept before this step. Signed in as a stand-in account (written into
 * the browser's storage); the database is played by the test, which records what the site sends it. Needs the site started
 * with KR_TEST_PAGES=1 and a dummy Supabase address; KR_BASE_URL says where it runs.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const ME = '11111111-2222-4333-8444-555555555555';
const SOMEONE_ELSE = '99999999-2222-4333-8444-555555555555';

type Call = { path: string; method: string; body: unknown };
type Db = { stock?: unknown[]; stockMissing?: boolean; saved?: Record<string, unknown> };

/** Signs the stand-in account in to one portal, with whatever this phone already holds, and plays the database. */
async function standIn(page: Page, portal: 'dealer' | 'farmer', phone: Record<string, string>, db: Db = {}) {
  const role = portal === 'dealer' ? 'DEALER' : 'FARMER';
  await page.addInitScript(
    ({ id, portalId, r, kept }) => {
      if (sessionStorage.getItem('kr-test-started')) return; // a reload keeps what the page itself wrote
      sessionStorage.setItem('kr-test-started', '1');
      const now = Date.now();
      localStorage.setItem(
        'sb-testproject-auth-token',
        JSON.stringify({
          access_token: 'header.payload.signature',
          refresh_token: 'refresh',
          token_type: 'bearer',
          expires_in: 3600,
          expires_at: Math.floor(now / 1000) + 3600,
          user: { id, aud: 'authenticated', role: 'authenticated', email: 'test.person@example.com', created_at: new Date(now - 864e5).toISOString(), app_metadata: {}, user_metadata: { full_name: 'Test Person', portals: [portalId], roles: [r] } },
        }),
      );
      localStorage.setItem('kr_portal_signins', JSON.stringify({ [id]: { [portalId]: now } }));
      localStorage.setItem('kr_portal_signins_since', String(now - 1000));
      localStorage.setItem('kr_last_active', String(now));
      localStorage.setItem('user_roles', JSON.stringify([r]));
      localStorage.setItem('user_role', r);
      localStorage.setItem('kyc_status', 'submitted');
      for (const [k, v] of Object.entries(kept)) localStorage.setItem(k, v);
    },
    { id: ME, portalId: portal, r: role, kept: phone },
  );
  const calls: Call[] = [];
  let licences: unknown[] = [];
  await page.route('**/api/supabase/**', (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^.*\/api\/supabase/, '');
    let body: unknown = null;
    try {
      body = req.postDataJSON();
    } catch {
      body = req.postData();
    }
    calls.push({ path: path + url.search, method: req.method(), body });
    if (path === '/rest/v1/rpc/kr_dealer_stock_save') return route.fulfill({ json: 1 });
    if (path === '/rest/v1/rpc/kr_dealer_licence_send') {
      licences = [{ kind: 'gst', file_name: 'gst.pdf', state: 'sent', note: null, sent_at: new Date().toISOString(), checked_at: null }];
      return route.fulfill({ json: null });
    }
    if (path === '/rest/v1/dealer_licences') return route.fulfill({ json: licences });
    if (path === '/rest/v1/dealer_stock') {
      if (db.stockMissing) return route.fulfill({ status: 404, json: { code: 'PGRST205', message: "Could not find the table 'public.dealer_stock' in the schema cache" } });
      return route.fulfill({ json: db.stock ?? [] });
    }
    if (path === '/rest/v1/saved_state') {
      if (req.method() !== 'GET') return route.fulfill({ status: 201, json: [] });
      const key = url.searchParams.get('key')?.replace(/^eq\./, '') ?? '';
      const row = db.saved && key in db.saved ? { value: db.saved[key] } : null;
      const single = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object');
      if (single) return row ? route.fulfill({ json: row }) : route.fulfill({ status: 406, json: { code: 'PGRST116', message: 'no rows' } });
      return route.fulfill({ json: row ? [row] : [] });
    }
    if (/\/rest\/v1\/rpc\//.test(path)) return route.fulfill({ json: [] });
    if (/\/auth\/v1\//.test(path)) return route.fulfill({ json: {} });
    return route.fulfill({ json: [] });
  });
  return calls;
}
const sent = (calls: Call[], path: string) => calls.filter((c) => c.path.startsWith(path) && c.method === 'POST');

const OLD_BATCH = { id: 'B-OLD1', name: 'Captan 50% WP', batch: 'CAP-77', expiry: '2027-05-01', stock: 12, type: 'pesticide', registered: false };

test.describe('a dealer', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('the stock kept on this phone before is sent once; a new batch is sent; a licence file is sent and waits for KashRoot', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // A list this phone kept before things were saved on the server (no owner written down).
    const calls = await standIn(page, 'dealer', { kr_dealer_batches_v2: JSON.stringify([OLD_BATCH]), kr_dealer_licences_v2: JSON.stringify([{ id: 'L-4', name: 'GST', file: 'gst.pdf', verified: true }]) });
    await page.goto('/dealer/dashboard', { waitUntil: 'load' });

    await expect.poll(() => sent(calls, '/rest/v1/rpc/kr_dealer_stock_save').length, { timeout: 30_000 }).toBeGreaterThan(0);
    expect(sent(calls, '/rest/v1/rpc/kr_dealer_stock_save')[0].body).toEqual({ p_rows: [OLD_BATCH] });
    await expect(page.locator('[data-sync="saved"]').first()).toHaveText('Saved to your account.');
    await expect(page.getByText('CAP-77').first()).toBeVisible();

    // A new batch: on the screen at once, and sent with the rest.
    await page.getByRole('button', { name: 'Add batch' }).first().click();
    await page.getByLabel('Product').fill('Urea 46% (45 kg)');
    await page.getByLabel('Batch code').fill('ur-2027-a');
    await page.getByLabel('Expiry').fill('2027-12-31');
    await page.getByLabel('Stock (units)').fill('30');
    await page.getByRole('dialog').getByRole('button', { name: 'Add batch' }).click();
    await expect.poll(() => sent(calls, '/rest/v1/rpc/kr_dealer_stock_save').length, { timeout: 15_000 }).toBeGreaterThan(1);
    const last = sent(calls, '/rest/v1/rpc/kr_dealer_stock_save').at(-1)!.body as { p_rows: { batch: string; stock: number }[] };
    expect(last.p_rows.map((r) => [r.batch, r.stock])).toEqual([['UR-2027-A', 30], ['CAP-77', 12]]);

    // The old checklist's "verified" (a file name only, nothing ever sent) is gone; a file is really sent.
    await page.getByRole('tab', { name: /Compliance/ }).first().click();
    const gst = page.locator('[data-licence="gst"]');
    await expect(gst).toHaveAttribute('data-state', 'none');
    await expect(gst).toContainText('Not sent yet');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), gst.getByRole('button', { name: 'Upload' }).click()]);
    await chooser.setFiles({ name: 'gst.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 a test page') });
    await expect.poll(() => sent(calls, '/rest/v1/rpc/kr_dealer_licence_send').length, { timeout: 15_000 }).toBe(1);
    const file = sent(calls, '/rest/v1/rpc/kr_dealer_licence_send')[0].body as { p_kind: string; p_file_name: string; p_file_data: string };
    expect(file.p_kind).toBe('gst');
    expect(file.p_file_name).toBe('gst.pdf');
    expect(file.p_file_data.startsWith('data:application/pdf;base64,')).toBe(true);
    await expect(gst).toHaveAttribute('data-state', 'sent');
    await expect(gst).toContainText('waiting for KashRoot to check it');
    expect(await page.evaluate(() => localStorage.getItem('kr_dealer_licences_v2'))).toBeNull();
    expect(errors).toEqual([]);
  });

  test('another account’s list on this phone is neither shown nor sent; the server’s list is shown', async ({ page }) => {
    const calls = await standIn(
      page,
      'dealer',
      { kr_dealer_batches_v2: JSON.stringify([OLD_BATCH]), 'kr_sync:kr_dealer_batches_v2': JSON.stringify({ owner: SOMEONE_ELSE, dirty: true }) },
      { stock: [{ id: 'B-SRV', name: 'Mancozeb 75 WP', batch: 'MZ-5', expiry: '2027-08-01', stock: 7, manufacturer: null, type: 'pesticide', registration: null, registered: true }] },
    );
    await page.goto('/dealer/dashboard', { waitUntil: 'load' });
    await expect(page.getByText('MZ-5').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('CAP-77')).toHaveCount(0);
    expect(sent(calls, '/rest/v1/rpc/kr_dealer_stock_save')).toEqual([]);
    expect(JSON.parse((await page.evaluate(() => localStorage.getItem('kr_sync:kr_dealer_batches_v2'))) ?? '{}')).toEqual({ owner: ME, dirty: false });
  });

  test('before the database step is run, the screen still works from this phone and says so', async ({ page }) => {
    await standIn(page, 'dealer', { kr_dealer_batches_v2: JSON.stringify([OLD_BATCH]), 'kr_sync:kr_dealer_batches_v2': JSON.stringify({ owner: ME, dirty: false }) }, { stockMissing: true });
    await page.goto('/dealer/dashboard', { waitUntil: 'load' });
    await expect(page.locator('[data-sync="not-set-up"]').first()).toContainText('Kept on this phone only for now', { timeout: 30_000 });
    await expect(page.getByText('CAP-77').first()).toBeVisible();
  });
});

test('a farmer’s season planner tick is saved to the account', async ({ page }) => {
  const calls = await standIn(page, 'farmer', {});
  await page.goto('/farmer/season-planner', { waitUntil: 'load' });
  await expect(page.locator('[data-sync="saved"]').first()).toBeVisible({ timeout: 30_000 });
  await page.locator('input[type="checkbox"]').first().check();
  await expect.poll(() => sent(calls, '/rest/v1/saved_state').length, { timeout: 15_000 }).toBeGreaterThan(0);
  const row = sent(calls, '/rest/v1/saved_state').at(-1)!.body as { user_id: string; key: string; value: string[] };
  expect(row.user_id).toBe(ME);
  expect(row.key).toBe('season_ticks');
  expect(row.value).toHaveLength(1);
  expect(row.value[0]).toMatch(/^Apple\|\d+\|.+/);
});

test('the code: sign-ins recorded, nothing claims "saved" or "verified" that was not, the setup step listed', () => {
  expect(read('src/lib/auth/portalAccess.ts')).toContain("supabase.rpc('kr_note_signin', { p_portal: portal, p_device: device })");
  const dealer = read('src/app/(dashboards)/dealer/dashboard/page.tsx');
  expect(dealer).not.toContain('verified: true');
  expect(dealer).toContain("useSynced<Batch[]>('kr_dealer_batches_v2', NO_BATCHES, DEALER_STOCK)");
  expect(read('src/components/portal/MyDetailsPanel.tsx')).not.toContain('Saved on this device');
  expect(read('src/app/(dashboards)/kissan-tools/dashboard/page.tsx')).toContain('useSynced<CartLine[]>(CART_KEY, EMPTY_CART, CART_REMOTE)');
  const wizard = read('src/components/rental/owner/OwnerWizard.tsx');
  expect(wizard).toContain('keepColdDraft(listing, d);');
  expect(wizard).toContain('coldDraftOnAccount(listing?.id ?? null)');
  const once = read('supabase/RUN_THIS_ONCE.sql');
  expect(once).toContain('-- ════════ 20261203000000_saved_on_server.sql ════════');
  expect(once).toContain("(57, 'Saved on the server: people, sign-ins, dealer stock and licences, planner, cart, unfinished setups', '20261203000000_saved_on_server.sql'");
  // The admin checks licences; nothing else can mark one verified.
  const sql = read('supabase/migrations/20261203000000_saved_on_server.sql');
  expect(sql).toContain("if not public.kr_has_role('ADMIN') then raise exception 'Only KashRoot admins can check licences'; end if;");
  expect(sql).toContain('revoke all on public.dealer_licences from anon, authenticated;');
  expect(read('src/app/(dashboards)/admin/dashboard/page.tsx')).toContain('<DealerLicencesPanel />');
});
