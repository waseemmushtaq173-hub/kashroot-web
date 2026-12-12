/**
 * Weather and mandi prices are never served from Next.js's data cache: when its background refresh failed it kept
 * handing out the same answer for days (the live page showed a forecast from 6 December on 12 December, stamped "now").
 * And a forecast whose own "now" is hours old is refused rather than shown as today's.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { FORECAST_LATE_MS, forecastAgeMs } from '../src/lib/forecastAge';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

test('a forecast whose "now" is days old counts as old; one from this quarter hour does not', () => {
  const now = Date.parse('2026-12-12T15:25:00Z'); // 20:55 in Srinagar (UTC+5:30)
  expect(forecastAgeMs('2026-12-12T20:45', 19800, now)).toBe(10 * 60_000);
  expect(forecastAgeMs('2026-12-12T20:45', 19800, now)).toBeLessThan(FORECAST_LATE_MS);
  expect(forecastAgeMs('2026-12-06T17:45', 19800, now)).toBeGreaterThan(6 * 24 * 3600_000 - 4 * 3600_000);
  expect(forecastAgeMs('2026-12-06T17:45', 19800, now)).toBeGreaterThan(FORECAST_LATE_MS);
  // Nothing to judge by: not refused.
  expect(forecastAgeMs(undefined, 19800, now)).toBe(0);
  expect(forecastAgeMs('soon', 19800, now)).toBe(0);
});

test('the weather and price fetches always ask the source again', () => {
  const weather = read('src/lib/server/weather.ts');
  expect(weather).toContain("cache: 'no-store'");
  expect(weather).not.toMatch(/next:\s*\{\s*revalidate/);
  expect(weather).toContain('forecastAgeMs(now?.time, j.utc_offset_seconds)');
  expect(read('src/app/api/orchard/scab/route.ts')).not.toMatch(/next:\s*\{\s*revalidate/);
  // Agmarknet and data.gov.in (govFetch) are asked again unless a caller chooses otherwise; none of the price readers does.
  expect(read('src/lib/server/govFetch.ts')).toMatch(/timeout = 12_000, revalidate = 0\)/);
  for (const f of ['src/lib/server/mandi.ts', 'src/lib/server/agmarknet.ts']) expect(read(f)).not.toMatch(/govFetch\([^)]*,\s*\d+_?\d*,\s*[1-9]/);
});
