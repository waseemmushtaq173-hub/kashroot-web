/** A device in a few words, for e-mails and the sign-in record (no network, no secrets). */

/** "Chrome on Android, Srinagar": from the browser's own description and the city Vercel guesses (header x-vercel-ip-city). */
export function deviceName(userAgent: string, cityHeader: string | null): string {
  const ua = userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'a browser';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  let city = '';
  try {
    city = decodeURIComponent(cityHeader ?? '').replace(/[^\p{L}\p{M} .'-]/gu, '').trim().slice(0, 30);
  } catch {
    city = '';
  }
  return `${browser}${os ? ` on ${os}` : ''}${city ? `, ${city}` : ''}`;
}
