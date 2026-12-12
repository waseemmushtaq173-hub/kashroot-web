/**
 * Test page for rich text (components/portal/RichText): the editor with its toolbar and preview, and how saved text with
 * marks is drawn. Exists only when the server starts with KR_TEST_PAGES=1; everywhere else "not found".
 */
import { notFound } from 'next/navigation';

import { RichTextTestPage } from './client';

export const dynamic = 'force-dynamic';
export const metadata = { robots: { index: false, follow: false } };

export default function Page() {
  if (process.env.KR_TEST_PAGES !== '1') notFound();
  return <RichTextTestPage />;
}
