/**
 * Rich Text Format in KashRoot (lib/rtf, components/portal/RichText, 20261212000000_rich_text_files.sql):
 *   - a dealer can send a licence as an .rtf document; one with an embedded object is refused before it is sent;
 *   - documents KashRoot writes (receipt, soil report) are valid RTF, with every character kept;
 *   - the rich text editor's toolbar adds marks, and saved marks are drawn as bold, italic, headings and lists, never as HTML.
 * The browser parts need the site started with KR_TEST_PAGES=1 and a dummy Supabase address; KR_BASE_URL says where it runs.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { DOC_ACCEPT, isRtfFile, rtfDocument, rtfProblem, rtfText, safeFileName } from '../src/lib/rtf';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const ME = '11111111-2222-4333-8444-555555555555';

test('documents KashRoot writes are valid RTF and keep every character', () => {
  expect(rtfText('a{b}c\\d')).toBe('a\\{b\\}c\\\\d');
  expect(rtfText('Two\nlines')).toBe('Two\\line lines');
  expect(rtfText('₹1,500')).toBe('\\u8377?1,500');
  expect(rtfText('سیب')).toBe('\\u1587?\\u1740?\\u1576?');
  expect(rtfText('🍎')).toBe('\\u-10180?\\u-8370?'); // U+1F34E as the pair D83C DF4E
  const doc = rtfDocument([
    { kind: 'title', text: 'KashRoot · Cold storage receipt KR-1' },
    { kind: 'pairs', rows: [['Farmer', 'Test {Farmer}']] },
    { kind: 'table', head: ['Item', 'Amount'], rows: [['Bins × 10', '₹5,000'], ['Total', '₹5,000']] },
    { kind: 'list', items: ['Chamber 1, floor 2'] },
    { kind: 'para', text: 'Note', small: true },
  ]);
  expect(doc.startsWith('{\\rtf1\\ansi')).toBe(true);
  // Braces balance (escaped ones aside), so Word opens it.
  let depth = 0;
  for (let i = 0; i < doc.length; i++) {
    if (doc[i] === '\\') i++;
    else if (doc[i] === '{') depth++;
    else if (doc[i] === '}') depth--;
    expect(depth).toBeGreaterThanOrEqual(0);
  }
  expect(depth).toBe(0);
  expect(doc).toContain('Test \\{Farmer\\}');
  expect(doc).toContain('\\u8377?5,000');
  expect(doc).toContain('\\row');
});

test('an .rtf upload is checked before it is sent, the same way the database checks it', () => {
  expect(isRtfFile({ name: 'report.RTF', type: '' })).toBe(true);
  expect(isRtfFile({ name: 'x.pdf', type: 'text/rtf' })).toBe(true);
  expect(isRtfFile({ name: 'x.pdf', type: 'application/pdf' })).toBe(false);
  expect(DOC_ACCEPT).toContain('.rtf');
  expect(rtfProblem('{\\rtf1\\ansi Soil pH 6.4\\par}')).toBeNull();
  expect(rtfProblem('MZ not a document')).toMatch(/not a real \.rtf/);
  for (const bad of [
    '{\\rtf1 {\\object\\objemb}}', '{\\rtf1 {\\*\\objdata 01}}', '{\\rtf1 {\\*\\template http://x}}', '{\\rtf1 {\\*\\datastore 01}}',
    '{\\rtf1 {\\field{\\*\\fldinst DDEAUTO cmd}}}',
    // the ways round a word list: lower case, a split or escaped keyword, other fields that fetch, odd case, a line break
    '{\\rtf1 {\\field{\\*\\fldinst ddeauto c:\\\\windows\\\\system32\\\\cmd.exe "/k calc"}}}',
    "{\\rtf1 {\\field{\\*\\fldinst {D}{DEAUTO} cmd}}}", "{\\rtf1 {\\field{\\*\\fldinst \\'44DEAUTO cmd}}}",
    '{\\rtf1 {\\field{\\*\\fldinst INCLUDEPICTURE "\\\\\\\\attacker\\\\x" \\\\d}}}', '{\\rtf1 {\\field{\\*\\fldinst LINK Excel "http://x"}}}',
    '{\\rtf1 {\\FIELD{\\*\\FLDINST X}}}', '{\\rtf1 {\\fi\r\neld{\\*\\fld\ninst X}}}',
    '{\\rtf1 {\\*\\mailmerge {\\*\\mmconnectstr x}}}', '{\\rtf1 {\\shp{\\*\\shpinst{\\sp{\\sn pibName}{\\sv \\\\\\\\attacker\\\\x}}}}}',
    // a picture property name escaped or split (the shape words are refused, not the property name)
    "{\\rtf1 {\\*\\picprop{\\sp{\\sn \\'70ibName}{\\sv x}}}}", '{\\rtf1 {\\sp{\\sn {\\*\\x}pibName}{\\sv x}}}', '{\\rtf1 {\\sp{\\SN pib{}Name}{\\sv x}}}',
    '{\\rtf1 {\\fonttbl{\\f0 X{\\*\\fontemb{\\*\\fontfile \\\\\\\\attacker\\\\x.ttf}}}}}',
  ]) {
    expect(rtfProblem(bad), bad).toMatch(/a field, a link or an embedded object/);
  }
  // A kept file is saved under the extension of what it really is, whatever name the uploader typed.
  expect(safeFileName('soil_report.hta', 'data:application/rtf;base64,e30=')).toBe('soil_report.rtf');
  expect(safeFileName('run.bat', 'data:application/pdf;base64,JVBE')).toBe('run.pdf');
  expect(safeFileName('C:\\Users\\x\\photo.JPG', 'data:image/jpeg;base64,/9j/')).toBe('photo.jpg');
  expect(safeFileName('../../evil".cmd', 'data:image/png;base64,iVBO')).toBe('evil.png');
  expect(safeFileName('', 'data:image/webp;base64,UklG', 'lab-report')).toBe('lab-report.webp');
  expect(safeFileName('x.rtf', 'data:text/html;base64,PGgx')).toBe('x.bin');
  expect(read('supabase/migrations/20261212000000_rich_text_files.sql')).toContain("public.kr_doc_file_name(p_file_name, file, 'lab-report')");
  // Ordinary words that merely look like the control words are fine.
  expect(rtfProblem('{\\rtf1\\ansi The field was tested, objects noted, template DDE.\\par}')).toBeNull();
  // Control words that only start the same way (\\snext, \\sprsspbf, \\svb…) are fine.
  expect(rtfProblem('{\\rtf1 {\\stylesheet{\\s1\\snext0 Normal;}}\\sprsspbf\\fieldsx Text\\par}')).toBeNull();
  const sql = read('supabase/migrations/20261212000000_rich_text_files.sql');
  expect(sql).toContain("alter table public.lab_reports add constraint lab_reports_file_data_check check (public.kr_doc_file_ok(file_data));");
  expect(sql).toContain("alter table public.dealer_licences add constraint dealer_licences_file_data_check check (public.kr_doc_file_ok(file_data));");
  expect(read('supabase/RUN_THIS_ONCE.sql')).toContain("(58, 'Lab reports and dealer licences can be Rich Text (.rtf) files, checked for safety', '20261212000000_rich_text_files.sql'");
});

async function dealer(page: Page) {
  await page.addInitScript((id) => {
    const now = Date.now();
    localStorage.setItem('sb-testproject-auth-token', JSON.stringify({ access_token: 'header.payload.signature', refresh_token: 'refresh', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(now / 1000) + 3600, user: { id, aud: 'authenticated', role: 'authenticated', email: 'test.person@example.com', created_at: new Date(now - 864e5).toISOString(), app_metadata: {}, user_metadata: { full_name: 'Test Person', portals: ['dealer'], roles: ['DEALER'] } } }));
    localStorage.setItem('kr_portal_signins', JSON.stringify({ [id]: { dealer: now } }));
    localStorage.setItem('kr_portal_signins_since', String(now - 1000));
    localStorage.setItem('kr_last_active', String(now));
    localStorage.setItem('user_roles', JSON.stringify(['DEALER']));
    localStorage.setItem('user_role', 'DEALER');
    localStorage.setItem('kyc_status', 'submitted');
  }, ME);
  const sends: { p_file_name: string; p_file_data: string }[] = [];
  let licences: unknown[] = [];
  await page.route('**/api/supabase/**', (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^.*\/api\/supabase/, '');
    if (path === '/rest/v1/rpc/kr_dealer_licence_send') {
      const b = req.postDataJSON() as { p_file_name: string; p_file_data: string };
      sends.push(b);
      licences = [{ kind: 'gst', file_name: b.p_file_name, state: 'sent', note: null, sent_at: new Date().toISOString(), checked_at: null }];
      return route.fulfill({ json: null });
    }
    if (path === '/rest/v1/dealer_licences') return route.fulfill({ json: licences });
    if (/\/auth\/v1\//.test(path)) return route.fulfill({ json: {} });
    return route.fulfill({ json: [] });
  });
  return sends;
}

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('a dealer sends a licence as an .rtf document; one with an embedded object or a field is refused before sending', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const sends = await dealer(page);
    await page.goto('/dealer/dashboard', { waitUntil: 'load' });
    await page.getByRole('tab', { name: /Compliance/ }).first().click();
    const gst = page.locator('[data-licence="gst"]');
    await expect(page.getByText('Send a PDF, a photo or an .rtf document of each')).toBeVisible();

    // A document saved from Word as an .rtf with an embedded object: refused, nothing sent.
    let [chooser] = await Promise.all([page.waitForEvent('filechooser'), gst.getByRole('button', { name: 'Upload' }).click()]);
    await chooser.setFiles({ name: 'gst.rtf', mimeType: 'application/rtf', buffer: Buffer.from('{\\rtf1\\ansi {\\object\\objemb {\\*\\objdata 0105}}}') });
    await expect(page.getByText(/a field, a link or an embedded object/)).toBeVisible();
    expect(sends).toHaveLength(0);

    // A field written in lower case (Word runs it all the same): refused too, nothing sent.
    [chooser] = await Promise.all([page.waitForEvent('filechooser'), gst.getByRole('button', { name: 'Upload' }).click()]);
    await chooser.setFiles({ name: 'gst.rtf', mimeType: '', buffer: Buffer.from('{\\rtf1 {\\field{\\*\\fldinst ddeauto cmd}}}') });
    await expect(page.getByText(/a field, a link or an embedded object/)).toHaveCount(2);
    expect(sends).toHaveLength(0);

    // A plain .rtf (the phone gives it no type): sent as application/rtf, byte for byte.
    const body = '{\\rtf1\\ansi\\deff0 GST registration 01ABCDE1234F1Z5\\par}';
    [chooser] = await Promise.all([page.waitForEvent('filechooser'), gst.getByRole('button', { name: 'Upload' }).click()]);
    await chooser.setFiles({ name: 'gst.rtf', mimeType: '', buffer: Buffer.from(body) });
    await expect.poll(() => sends.length, { timeout: 15_000 }).toBe(1);
    expect(sends[0].p_file_name).toBe('gst.rtf');
    expect(sends[0].p_file_data.startsWith('data:application/rtf;base64,')).toBe(true);
    expect(Buffer.from(sends[0].p_file_data.split(',')[1], 'base64').toString()).toBe(body);
    await expect(gst).toHaveAttribute('data-state', 'sent');
    expect(errors).toEqual([]);
  });

  test('the editor toolbar adds marks; saved marks are drawn as bold, italic, headings and lists, never as HTML', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('dialog', (d) => {
      errors.push(`dialog: ${d.message()}`);
      void d.dismiss();
    });
    await page.goto('/test-pages/rich-text', { waitUntil: 'load' });
    const box = page.getByRole('textbox', { name: 'Answer' });
    await box.fill('Spray now');
    await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 5));
    await page.getByRole('button', { name: 'Bold' }).click();
    await expect(page.getByTestId('raw')).toHaveText('**Spray** now');
    await box.fill('Prune\nRake');
    await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, el.value.length));
    await page.getByRole('button', { name: 'Numbered list' }).click();
    await expect(page.getByTestId('raw')).toHaveText('1. Prune\n2. Rake');
    await page.getByRole('button', { name: 'Numbered list' }).click();
    await expect(page.getByTestId('raw')).toHaveText('Prune\nRake');
    await page.getByRole('button', { name: 'Preview' }).click();
    // The preview shows the text drawn, in place of the box.
    await expect(page.getByRole('textbox', { name: 'Answer' })).toHaveCount(0);
    await expect(page.locator('[data-rich-editor] p').first()).toHaveText('PruneRake');
    await page.getByRole('button', { name: 'Write' }).click();
    await expect(page.getByRole('textbox', { name: 'Answer' })).toHaveValue('Prune\nRake');

    const saved = page.getByRole('region', { name: 'Saved answer' });
    await expect(saved.locator('strong')).toHaveText('before rain');
    await expect(saved.locator('em')).toHaveText('again');
    await expect(saved.locator('ul > li')).toHaveText(['Remove fallen leaves', 'Prune for air']);
    await expect(saved.locator('ol > li')).toHaveText(['Check the label', 'Ask an agronomist']);
    await expect(saved.getByText('Apple scab')).toHaveClass(/font-bold/);
    // Typed HTML stays text; a lone * stays a star.
    await expect(saved.locator('img')).toHaveCount(0);
    await expect(saved).toContainText('<img src=x onerror=alert(1)> 2 * 3 * 4');
    await expect(page.getByTestId('plain')).toContainText('Spray before rain, then again after 10 days.');
    await expect(page.getByTestId('plain')).not.toContainText('**');
    expect(errors).toEqual([]);
  });
});
