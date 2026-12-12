/** How old a weather answer really is (src/lib/server/weather.ts refuses one whose "now" is hours old). */

/** Open-Meteo's "now" is the current quarter hour: an answer whose "now" is older than this is an old copy. */
export const FORECAST_LATE_MS = 3 * 3600_000;

/** How old a forecast's "current" time is, given as local time ("2026-12-12T17:45") and the place's UTC offset. */
export function forecastAgeMs(localTime: unknown, utcOffsetSeconds: unknown, nowMs = Date.now()): number {
  if (typeof localTime !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(localTime)) return 0;
  const asUtc = Date.parse(`${localTime.slice(0, 16)}:00Z`);
  const offset = typeof utcOffsetSeconds === 'number' ? utcOffsetSeconds : 0;
  return Number.isFinite(asUtc) ? nowMs - (asUtc - offset * 1000) : 0;
}
