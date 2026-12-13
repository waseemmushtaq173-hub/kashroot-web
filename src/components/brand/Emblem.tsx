import { useId, type SVGProps } from 'react';

/** Outline of a chinar leaf: five pointed, toothed lobes (120×120 box). */
export const CHINAR_PATH =
  'M60.0 5.0 L62.5 11.6 L65.5 9.9 L66.5 17.1 L70.5 15.5 L70.0 24.8 L73.5 24.8 L69.5 40.2 L76.5 34.7 L78.0 28.7 L81.5 31.4 L86.0 24.2 L88.0 28.1 L97.0 19.9 L104.0 17.1 L101.5 26.5 L99.5 34.7 L95.0 36.4 L97.5 41.9 L90.5 48.5 L93.5 51.8 L84.0 60.0 L91.0 62.8 L95.0 60.6 L96.0 67.7 L102.5 74.3 L97.0 76.5 L99.0 84.2 L90.0 82.0 L88.0 88.6 L80.0 82.0 L76.5 85.9 L69.0 78.7 L62.5 83.1 L61.5 86.4 L57.5 83.1 L51.0 78.7 L43.5 85.9 L40.0 82.0 L32.0 88.6 L30.0 82.0 L21.0 84.2 L23.0 76.5 L17.5 74.3 L24.0 67.7 L25.0 60.6 L29.0 62.8 L36.0 60.0 L26.5 51.8 L29.5 48.5 L22.5 41.9 L25.0 36.4 L20.5 34.7 L18.5 26.5 L16.0 17.1 L23.0 19.9 L32.0 28.1 L34.0 24.2 L38.5 31.4 L42.0 28.7 L43.5 34.7 L50.5 40.2 L46.5 24.8 L50.0 24.8 L49.5 15.5 L53.5 17.1 L54.5 9.9 L57.5 11.6 L60.0 5.0 Z';

/** The five veins of the leaf, from the stem out to each lobe. */
const VEINS = ['M60 84 L60 12', 'M60 74 L100 22', 'M60 74 L20 22', 'M60 79 L101 75', 'M60 79 L19 75'];
/** The leaf's thickness, drawn as layers stepping down in half units, darkest at the bottom. */
const DEPTH = ['#4A1904', '#541C05', '#5E2006', '#682507', '#722A08', '#7C2F0A', '#86340B', '#90390D'];
const STEM = 'M60.3 82 C60.7 94 61.2 104 60.5 114';

/**
 * The KashRoot emblem, in 3D: a raised autumn chinar leaf — the Valley's tree —
 * with real thickness, a lit face, raised veins and a soft shadow, on a deep
 * wine tile with a champagne gold bevel and a glossy top light.
 *
 * public/icons/*.png, src/app/icon.svg and src/app/apple-icon.png are drawn from
 * the same design (scripts/generate-icons.mjs), so the app icon, the opening
 * screen and the header show one logo.
 *
 * Gradient ids are made unique per instance, so several emblems can sit on
 * one page. Decorative by default; pass `title` to label it. `tile={false}`
 * draws the leaf alone, for light backgrounds.
 */
export function Emblem({ title, tile = true, ...props }: SVGProps<SVGSVGElement> & { title?: string; tile?: boolean }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const u = (name: string) => `${name}-${id}`;
  const url = (name: string) => `url(#${u(name)})`;
  return (
    <svg viewBox="0 0 120 120" width={40} height={40} role={title ? 'img' : undefined} aria-hidden={title ? undefined : true} aria-label={title} {...props}>
      {title ? <title>{title}</title> : null}
      <defs>
        <radialGradient id={u('bg')} cx="30%" cy="22%" r="95%"><stop offset="0" stopColor="#9E2A4E" /><stop offset="0.45" stopColor="#5E1230" /><stop offset="1" stopColor="#1E0A14" /></radialGradient>
        <linearGradient id={u('rim')} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#F6E4BC" /><stop offset="0.5" stopColor="#C9A15B" /><stop offset="1" stopColor="#7A5520" /></linearGradient>
        <linearGradient id={u('gloss')} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#fff" stopOpacity="0.22" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></linearGradient>
        <radialGradient id={u('halo')} cx="50%" cy="50%" r="50%"><stop offset="0" stopColor="#F3C77A" stopOpacity="0.45" /><stop offset="0.6" stopColor="#C9A15B" stopOpacity="0.12" /><stop offset="1" stopColor="#C9A15B" stopOpacity="0" /></radialGradient>
        <radialGradient id={u('face')} cx="34%" cy="24%" r="82%"><stop offset="0" stopColor="#FFE0A6" /><stop offset="0.28" stopColor="#FFAE4F" /><stop offset="0.62" stopColor="#EE7A26" /><stop offset="1" stopColor="#B94A12" /></radialGradient>
        <linearGradient id={u('edge')} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#FFF1D6" stopOpacity="0.95" /><stop offset="0.55" stopColor="#FFD39A" stopOpacity="0.25" /><stop offset="1" stopColor="#7C2D0B" stopOpacity="0.6" /></linearGradient>
        <linearGradient id={u('stem')} x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#F0714A" /><stop offset="1" stopColor="#8E2A12" /></linearGradient>
        <radialGradient id={u('spec')} cx="50%" cy="50%" r="50%"><stop offset="0" stopColor="#fff" stopOpacity="0.75" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></radialGradient>
        <filter id={u('blur')} x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="3" /></filter>
        <clipPath id={u('leaf')}><path d={CHINAR_PATH} /></clipPath>
        <clipPath id={u('tile')}><rect width="120" height="120" rx="26" /></clipPath>
      </defs>
      {tile && (
        <>
          <rect width="120" height="120" rx="26" fill={url('bg')} />
          <g clipPath={url('tile')}>
            <ellipse cx="60" cy="8" rx="78" ry="44" fill={url('gloss')} />
            <circle cx="60" cy="52" r="46" fill={url('halo')} />
          </g>
          <rect x="1.6" y="1.6" width="116.8" height="116.8" rx="24.6" fill="none" stroke={url('rim')} strokeWidth="2.6" />
          <rect x="4.4" y="4.4" width="111.2" height="111.2" rx="22" fill="none" stroke="#000" strokeOpacity="0.25" strokeWidth="1" />
        </>
      )}
      <g transform="translate(4.8 4.64) scale(0.92)">
        {/* The shadow the raised leaf casts on the tile. */}
        <path d={CHINAR_PATH} transform="translate(2.5 7)" fill="#0A0306" opacity="0.55" filter={url('blur')} />
        <path d={STEM} transform="translate(2 4)" fill="none" stroke="#0A0306" strokeOpacity="0.45" strokeWidth="3.4" strokeLinecap="round" filter={url('blur')} />
        {DEPTH.map((c, i) => (
          <path key={c} d={CHINAR_PATH} transform={`translate(0 ${(DEPTH.length - i) * 0.5})`} fill={c} />
        ))}
        <path d={STEM} transform="translate(0 1.2)" fill="none" stroke="#5A1F06" strokeWidth="4.2" strokeLinecap="round" />
        <path d={STEM} fill="none" stroke={url('stem')} strokeWidth="3.4" strokeLinecap="round" />
        <path d="M59.7 84 C60 94 60.4 103 59.9 111" fill="none" stroke="#FFC2A6" strokeOpacity="0.6" strokeWidth="0.8" strokeLinecap="round" />
        <path d={CHINAR_PATH} fill={url('face')} />
        <g clipPath={url('leaf')}>
          {/* The far half a shade darker: the leaf folds along its midrib. */}
          <path d="M60 0 L120 0 L120 120 L60 120 Z" fill="#7C2D0B" opacity="0.24" />
          {/* Raised veins: a shadow line under a lit ridge. */}
          {VEINS.map((v) => <path key={`s${v}`} d={v} transform="translate(0.7 0.9)" stroke="#8A3410" strokeOpacity="0.55" strokeWidth="1.7" fill="none" strokeLinecap="round" />)}
          {VEINS.map((v) => <path key={v} d={v} stroke="#FFE6BE" strokeOpacity="0.8" strokeWidth="0.95" fill="none" strokeLinecap="round" />)}
          <ellipse cx="40" cy="30" rx="22" ry="14" transform="rotate(-28 40 30)" fill={url('spec')} opacity="0.55" />
        </g>
        {/* The bevel: a lit top edge, a darker lower one. */}
        <path d={CHINAR_PATH} fill="none" stroke={url('edge')} strokeWidth="1.3" strokeLinejoin="round" />
      </g>
    </svg>
  );
}

/** "Kash" in the text colour, "Root" in gold foil, set in a display serif. */
export function Wordmark({ className = '' }: { className?: string }) {
  return (
    <span className={`font-bold tracking-tight ${className}`}>
      Kash
      <span className="bg-gradient-to-br from-amber-300 via-amber-500 to-amber-800 bg-clip-text text-transparent">Root</span>
    </span>
  );
}
