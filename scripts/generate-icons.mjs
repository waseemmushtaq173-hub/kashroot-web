/**
 * Draws KashRoot's app icons from the 3D emblem (the same design as
 * src/components/brand/Emblem.tsx) and writes:
 *
 *   src/app/icon.svg                 the browser tab icon (rounded tile)
 *   src/app/apple-icon.png           180×180, full square (iOS rounds it itself)
 *   public/icons/icon-192.png        rounded tile, clear corners
 *   public/icons/icon-512.png        rounded tile, clear corners (the app's opening screen)
 *   public/icons/icon-maskable-512.png  full-bleed wine, the leaf inside the safe circle
 *
 * Run with `node scripts/generate-icons.mjs` (needs Playwright's Chromium).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const emblemSource = readFileSync(new URL('../src/components/brand/Emblem.tsx', import.meta.url), 'utf8');
const LEAF = emblemSource.match(/CHINAR_PATH =\n {2}'([^']+)'/)[1];
const VEINS = ['M60 84 L60 12', 'M60 74 L100 22', 'M60 74 L20 22', 'M60 79 L101 75', 'M60 79 L19 75'];
const DEPTH = ['#4A1904', '#541C05', '#5E2006', '#682507', '#722A08', '#7C2F0A', '#86340B', '#90390D'];
const STEM = 'M60.3 82 C60.7 94 61.2 104 60.5 114';

/** The emblem as SVG. `round`: a rounded tile with a gold rim; otherwise a full square. `scale`: the leaf's size. */
function emblem({ round, scale }) {
  const rx = round ? 26 : 0;
  const tx = (60 - 60 * scale).toFixed(2);
  const ty = (58 - 58 * scale).toFixed(2);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
<defs>
<radialGradient id="bg" cx="30%" cy="22%" r="95%"><stop offset="0" stop-color="#9E2A4E"/><stop offset="0.45" stop-color="#5E1230"/><stop offset="1" stop-color="#1E0A14"/></radialGradient>
<linearGradient id="rim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#F6E4BC"/><stop offset="0.5" stop-color="#C9A15B"/><stop offset="1" stop-color="#7A5520"/></linearGradient>
<linearGradient id="gloss" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.22"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
<radialGradient id="halo" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#F3C77A" stop-opacity="0.45"/><stop offset="0.6" stop-color="#C9A15B" stop-opacity="0.12"/><stop offset="1" stop-color="#C9A15B" stop-opacity="0"/></radialGradient>
<radialGradient id="face" cx="34%" cy="24%" r="82%"><stop offset="0" stop-color="#FFE0A6"/><stop offset="0.28" stop-color="#FFAE4F"/><stop offset="0.62" stop-color="#EE7A26"/><stop offset="1" stop-color="#B94A12"/></radialGradient>
<linearGradient id="edge" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFF1D6" stop-opacity="0.95"/><stop offset="0.55" stop-color="#FFD39A" stop-opacity="0.25"/><stop offset="1" stop-color="#7C2D0B" stop-opacity="0.6"/></linearGradient>
<linearGradient id="stem" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#F0714A"/><stop offset="1" stop-color="#8E2A12"/></linearGradient>
<radialGradient id="spec" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#fff" stop-opacity="0.75"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
<filter id="blur" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="3"/></filter>
<clipPath id="leaf"><path d="${LEAF}"/></clipPath>
<clipPath id="tile"><rect width="120" height="120" rx="${rx}"/></clipPath>
</defs>
<rect width="120" height="120" rx="${rx}" fill="url(#bg)"/>
<g clip-path="url(#tile)"><ellipse cx="60" cy="8" rx="78" ry="44" fill="url(#gloss)"/><circle cx="60" cy="52" r="46" fill="url(#halo)"/></g>
${round ? '<rect x="1.6" y="1.6" width="116.8" height="116.8" rx="24.6" fill="none" stroke="url(#rim)" stroke-width="2.6"/>\n<rect x="4.4" y="4.4" width="111.2" height="111.2" rx="22" fill="none" stroke="#000" stroke-opacity="0.25" stroke-width="1"/>' : ''}
<g transform="translate(${tx} ${ty}) scale(${scale})">
<path d="${LEAF}" transform="translate(2.5 7)" fill="#0A0306" opacity="0.55" filter="url(#blur)"/>
<path d="${STEM}" transform="translate(2 4)" fill="none" stroke="#0A0306" stroke-opacity="0.45" stroke-width="3.4" stroke-linecap="round" filter="url(#blur)"/>
${DEPTH.map((c, i) => `<path d="${LEAF}" transform="translate(0 ${(DEPTH.length - i) * 0.5})" fill="${c}"/>`).join('\n')}
<path d="${STEM}" transform="translate(0 1.2)" fill="none" stroke="#5A1F06" stroke-width="4.2" stroke-linecap="round"/>
<path d="${STEM}" fill="none" stroke="url(#stem)" stroke-width="3.4" stroke-linecap="round"/>
<path d="M59.7 84 C60 94 60.4 103 59.9 111" fill="none" stroke="#FFC2A6" stroke-opacity="0.6" stroke-width="0.8" stroke-linecap="round"/>
<path d="${LEAF}" fill="url(#face)"/>
<g clip-path="url(#leaf)">
<path d="M60 0 L120 0 L120 120 L60 120 Z" fill="#7C2D0B" opacity="0.24"/>
${VEINS.map((v) => `<path d="${v}" transform="translate(0.7 0.9)" stroke="#8A3410" stroke-opacity="0.55" stroke-width="1.7" fill="none" stroke-linecap="round"/>`).join('\n')}
${VEINS.map((v) => `<path d="${v}" stroke="#FFE6BE" stroke-opacity="0.8" stroke-width="0.95" fill="none" stroke-linecap="round"/>`).join('\n')}
<ellipse cx="40" cy="30" rx="22" ry="14" transform="rotate(-28 40 30)" fill="url(#spec)" opacity="0.55"/>
</g>
<path d="${LEAF}" fill="none" stroke="url(#edge)" stroke-width="1.3" stroke-linejoin="round"/>
</g>
</svg>
`;
}

const round = emblem({ round: true, scale: 0.92 });
const square = emblem({ round: false, scale: 0.92 });
// A maskable icon is cut to a circle (or another shape) by the phone: the leaf stays inside the middle 80%.
const maskable = emblem({ round: false, scale: 0.7 });

writeFileSync(new URL('../src/app/icon.svg', import.meta.url), round);

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const page = await browser.newPage();
const render = async (svg, size, file) => {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
  await page.screenshot({ path: new URL(file, import.meta.url).pathname, omitBackground: true });
};
await render(round, 192, '../public/icons/icon-192.png');
await render(round, 512, '../public/icons/icon-512.png');
await render(maskable, 512, '../public/icons/icon-maskable-512.png');
await render(square, 180, '../src/app/apple-icon.png');
await browser.close();
console.log('Wrote src/app/icon.svg, src/app/apple-icon.png and public/icons/*.png');
