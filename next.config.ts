import type { NextConfig } from "next";

import { MARKET_PLACES } from "./src/lib/auth/roles";

/** The origin of an env URL, or '' (e.g. the Supabase project). */
const originOf = (url?: string, ws = false) => {
  try {
    const u = new URL(url ?? '');
    return ws ? `${u.protocol === 'http:' ? 'ws' : 'wss'}://${u.host}` : u.origin;
  } catch {
    return '';
  }
};
const supabase = originOf(process.env.NEXT_PUBLIC_SUPABASE_URL);
const dev = process.env.NODE_ENV !== 'production';
/** hCaptcha's own addresses (script js.hcaptcha.com, frames newassets.hcaptcha.com, API api.hcaptcha.com…). */
const HCAPTCHA = 'https://hcaptcha.com https://*.hcaptcha.com';
const RECAPTCHA = 'https://google.com https://*.google.com https://gstatic.com https://*.gstatic.com';
/** The official Google Maps JS SDK (script, its XHRs and fonts) used by the live tracking map when a key is configured. */
const GOOGLE_MAPS = 'https://maps.googleapis.com https://maps.gstatic.com https://*.gstatic.com https://fonts.gstatic.com';

/**
 * Content-Security-Policy: the browser may load scripts, styles and fonts only
 * from KashRoot itself, images only from KashRoot and the few map/photo hosts
 * it uses, and may send data only to KashRoot and the services listed. An
 * injected script therefore cannot pull in outside code or send people's data
 * to another site. ('unsafe-inline' scripts are still needed by Next.js's
 * own start-up code; 'unsafe-eval' only in development.)
 */
const CSP = [
  "default-src 'self'",
  // hCaptcha: the "I am human" check (components/security/HumanCheck) — its script, puzzle frame, styles and API.
  `script-src 'self' 'unsafe-inline' ${HCAPTCHA} ${RECAPTCHA} ${GOOGLE_MAPS}${dev ? " 'unsafe-eval'" : ''}`,
  `style-src 'self' 'unsafe-inline' ${HCAPTCHA} ${RECAPTCHA}`,
  `img-src 'self' data: blob: https://*.tile.openstreetmap.org https://tile.openstreetmap.org https://server.arcgisonline.com https://maps.googleapis.com https://maps.gstatic.com https://images.unsplash.com https://upload.wikimedia.org ${supabase}`.trim(),
  "font-src 'self' data: https://fonts.gstatic.com https://*.gstatic.com",
  ['connect-src', "'self'", 'https://api.data.gov.in', HCAPTCHA, RECAPTCHA, GOOGLE_MAPS, supabase, originOf(supabase, true), dev ? 'ws: http://localhost:* http://127.0.0.1:*' : ''].filter(Boolean).join(' '),
  "media-src 'self' blob: data:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  `frame-src 'self' ${HCAPTCHA} ${RECAPTCHA} https://www.openstreetmap.org https://*.openstreetmap.org`,
  `child-src 'self' blob: ${HCAPTCHA} ${RECAPTCHA} https://www.openstreetmap.org https://*.openstreetmap.org`,
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  ...(dev ? [] : ['upgrade-insecure-requests']),
].join('; ');

/**
 * Background workers run under the policy sent with their own script, not
 * the page's. Turbopack starts every worker from a turbopack-worker-*.js
 * bootstrap, and only workers load those files. KashForge's geometry
 * worker runs OpenCASCADE (WebAssembly), whose embind layer builds its
 * function wrappers with new Function(); both need eval rights. They are
 * granted to worker bootstraps only: pages keep the strict policy above, and
 * a worker has no access to the page, its forms or its storage.
 */
const WORKER_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
].join('; ');

const nextConfig: NextConfig = {
  // When this version was built: Admin → Security counts "since the last fix" from it.
  env: {
    NEXT_PUBLIC_BUILT_AT: new Date().toISOString(),
  },
  // This folder is the app. Without this, a package-lock.json in a parent
  // folder (on a developer's computer) is taken as the root instead.
  // (`next build` runs from this folder, here and on Vercel.)
  // turbopack: {
  //   root: process.cwd(),
  // },
  output: 'standalone',
  // Styles go inside each page instead of a separate file. On slow village
  // networks (or when a phone holds an old copy of a page) a separate style
  // file can fail to arrive, and the page then shows as plain unstyled text.
  // Inline styles always arrive with the page, and save a round trip on 2G/3G.
  experimental: {
    inlineCss: true,
  },
  // Photos (next/image: the home slideshow): AVIF where the browser takes it (about half the
  // bytes of WebP), else WebP.
  images: {
    formats: ['image/avif', 'image/webp'],
  },
  // Security headers on every response (see CSP above).
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
          { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=(self), payment=(), usb=(), serial=(), interest-cohort=()' },
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' },
          { key: 'Content-Security-Policy', value: CSP },
          { key: 'Cross-Origin-Resource-Policy', value: 'same-site' },
          { key: 'X-Permitted-Cross-Domain-Policies', value: 'none' },
          { key: 'X-DNS-Prefetch-Control', value: 'off' },
          { key: 'Origin-Agent-Cluster', value: '?1' },
        ],
      },
      // Worker bootstraps only (see WORKER_CSP). Listed last so it replaces the page policy for these files.
      {
        source: '/_next/static/chunks/:file(turbopack-worker-[^/]+\\.js)',
        headers: [{ key: 'Content-Security-Policy', value: WORKER_CSP }],
      },
    ];
  },
  async redirects() {
    return [
      // Portals folded into others keep their old links working: selling is
      // part of the Farmer portal; transport and "Track a load" are part of
      // Tracking (which also opens without signing in).
      { source: '/seller/:path*', has: [{ type: 'query', key: 'tab', value: '(?<tab>orders|payouts)' }], destination: '/farmer/dashboard?tab=:tab', permanent: false },
      { source: '/seller/:path*', destination: '/farmer/dashboard?tab=lots', permanent: false },
      { source: '/seller-studio', destination: '/farmer/dashboard?tab=lots', permanent: false },
      { source: '/provider/:path*', destination: '/tracking/dashboard', permanent: false },
      { source: '/logistics', destination: '/tracking/dashboard', permanent: false },
      { source: '/login/seller', destination: '/login/farmer', permanent: false },
      { source: '/login/logistics', destination: '/login/tracking', permanent: false },
      { source: '/register/seller', destination: '/register/farmer', permanent: false },
      // Agronomists make an Advisory account, then send their certificate in Advisory → "Are you an agronomist?" (Admin → Approvals).
      { source: '/register/agronomist', destination: '/register/expert', permanent: false },
      { source: '/register/logistics', destination: '/register/tracking', permanent: false },
      { source: '/track', destination: '/tracking/dashboard', permanent: false },
      { source: '/track/:code', destination: '/tracking/dashboard?code=:code', permanent: false },
      { source: '/farmer/listings/new', destination: '/farmer/dashboard?tab=lots&add=1', permanent: false },
      { source: '/farmer/listings/:id/edit', destination: '/farmer/dashboard?tab=lots', permanent: false },
      { source: '/buyer/discover', destination: MARKET_PLACES.buyProduce.href, permanent: false },
      { source: '/buyer/checkout/:id', destination: MARKET_PLACES.buyProduce.href, permanent: false },
      // The fertiliser tester is public now (no sign-in): one page for everyone.
      { source: '/farmer/tester', destination: '/supplies/tester', permanent: true },
      // Old demonstration pages that showed made-up people, prices and records.
      // Each now opens the real, working page for the same job.
      ...[
        ['/admin/analytics', '/admin/dashboard'],
        ['/admin/trust-safety', '/admin/dashboard'],
        ['/buyer-desk', '/buyer/dashboard'],
        ['/cold-store', '/rental/dashboard'],
        ['/consumer', MARKET_PLACES.buyProduce.href],
        ['/cooperative-hub', '/farmer/dashboard'],
        ['/expert-desk', '/expert'],
        ['/learn', '/expert'],
        ['/government-insights', '/mandi-weather'],
        ['/price-intelligence', '/mandi-weather'],
        ['/weather-alerts', '/mandi-weather'],
        ['/input-authenticity', '/supplies/tester'],
        ['/lender-view', '/'],
        ['/saathi', '/'],
        ['/sustainability', '/'],
        ['/schemes', '/farmer/dashboard'],
        ['/supplier-marketplace', MARKET_PLACES.farmSupplies.href],
        ['/supplies', MARKET_PLACES.farmSupplies.href],
        ['/supplies/hardware', MARKET_PLACES.farmSupplies.href],
        ['/supplies/hardware/compare', MARKET_PLACES.farmSupplies.href],
        ['/waste-market', MARKET_PLACES.buyProduce.href],
        ['/services', '/rental/dashboard'],
        ['/services/:id', '/rental/dashboard'],
        ['/traceability', '/tracking/dashboard'],
        // Orchard Health and the Season Planner are part of the Farmer portal.
        ['/orchard-health', '/farmer/orchard-health'],
        ['/season-planner', '/farmer/season-planner'],
        // The Kashmiri Lab (word list for the assistant) was removed.
        ['/koshur', '/'],
      ].map(([source, destination]) => ({ source, destination, permanent: false })),
    ];
  },
};

export default nextConfig;
