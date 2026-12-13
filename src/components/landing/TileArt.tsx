/**
 * Hand-drawn pictures for the home page's tiles: small trade objects with soft
 * light and shadow (a rate board, a balance, a shop bag, a bottle under a lens,
 * a shield, a checked truck), drawn for KashRoot rather than taken from an icon set.
 * KashRoot is a trade platform for many goods, so no picture is tied to one crop.
 *
 * Each picture is decorative (aria-hidden); the tile's name says what it is.
 * Gradient ids carry the picture's name, so two pictures never share one.
 */

const SVG = { viewBox: '0 0 64 64', width: 56, height: 56, 'aria-hidden': true, focusable: false } as const;

/** A shadow under every object, so they all stand on the same ground. */
function Ground() {
  return <ellipse cx="32" cy="58" rx="20" ry="3.2" fill="#3A1420" opacity="0.14" />;
}

/** A gold rupee coin: the mark that recurs across the set (every tile is about trade). */
function Coin({ x, y, r = 8, id }: { x: number; y: number; r?: number; id: string }) {
  return (
    <g>
      <defs>
        <radialGradient id={id} cx="35%" cy="30%" r="80%"><stop offset="0" stopColor="#FEF3C7" /><stop offset="0.5" stopColor="#FBBF24" /><stop offset="1" stopColor="#B45309" /></radialGradient>
      </defs>
      <circle cx={x} cy={y} r={r} fill={`url(#${id})`} />
      <circle cx={x} cy={y} r={r * 0.74} fill="none" stroke="#B45309" strokeWidth="0.9" opacity="0.6" />
      <text x={x} y={y + r * 0.4} textAnchor="middle" fontSize={r * 1.1} fontWeight="800" fill="#7C2D12" fontFamily="system-ui, sans-serif">₹</text>
    </g>
  );
}

/** A small parcel: goods of any kind, so the pictures are not tied to one crop. */
function Parcel({ x, y, w, h, id }: { x: number; y: number; w: number; h: number; id: string }) {
  return (
    <g>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#F2C38B" /><stop offset="1" stopColor="#B7793F" /></linearGradient>
      </defs>
      <rect x={x} y={y} width={w} height={h} rx="2" fill={`url(#${id})`} />
      <rect x={x + w / 2 - 2} y={y} width="4" height={h} fill="#FFF3DF" opacity="0.7" />
    </g>
  );
}

export function RatesArt() {
  return (
    <svg {...SVG}>
      <defs>
        <linearGradient id="rates-b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#FFFFFF" /><stop offset="1" stopColor="#E9EEF7" /></linearGradient>
        <linearGradient id="rates-l" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stopColor="#16A34A" /><stop offset="1" stopColor="#4ADE80" /></linearGradient>
      </defs>
      <Ground />
      <rect x="22" y="44" width="4" height="13" rx="1" fill="#8B5E34" />
      <rect x="38" y="44" width="4" height="13" rx="1" fill="#8B5E34" />
      <rect x="8" y="10" width="48" height="36" rx="6" fill="#1F2A44" />
      <rect x="10" y="12" width="44" height="32" rx="4.5" fill="url(#rates-b)" />
      <path d="M14 38h36M14 30h36M14 22h36" stroke="#CBD5E1" strokeWidth="0.8" strokeDasharray="2 2" />
      <path d="M14 37l8-6 6 3 8-9 6 2 8-9" fill="none" stroke="url(#rates-l)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M46 16.5l5.2 1.2-2 4.8z" fill="#22C55E" />
      <rect x="13" y="14" width="13" height="5" rx="2.5" fill="#E11D48" />
      <text x="19.5" y="17.9" textAnchor="middle" fontSize="4" fontWeight="700" fill="#fff" fontFamily="system-ui, sans-serif">₹</text>
      <Coin x={51} y={49} r={8} id="rates-coin" />
    </svg>
  );
}

export function CompareArt() {
  return (
    <svg {...SVG}>
      <defs>
        <linearGradient id="cmp-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#FDE68A" /><stop offset="0.55" stopColor="#F59E0B" /><stop offset="1" stopColor="#B45309" /></linearGradient>
      </defs>
      <Ground />
      <path d="M26 56h12l-2-6h-8z" fill="url(#cmp-g)" />
      <rect x="30.5" y="14" width="3" height="37" rx="1.5" fill="url(#cmp-g)" />
      <circle cx="32" cy="12" r="3.2" fill="url(#cmp-g)" />
      <path d="M9 19L55 15" stroke="#B45309" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M11 19L5 34M11 19l6 15M53 15l-6 15M53 15l6 15" stroke="#92400E" strokeWidth="0.9" />
      <path d="M3 34h16c0 4.5-3.6 7-8 7s-8-2.5-8-7z" fill="url(#cmp-g)" />
      <path d="M45 30h16c0 4.5-3.6 7-8 7s-8-2.5-8-7z" fill="url(#cmp-g)" />
      <Parcel x={5.5} y={25} w={11} h={9} id="cmp-p1" />
      <Coin x={53} y={25} r={5.5} id="cmp-c1" />
    </svg>
  );
}

export function EscrowArt() {
  return (
    <svg {...SVG}>
      <defs>
        <linearGradient id="esc-s" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#34D399" /><stop offset="1" stopColor="#065F46" /></linearGradient>
      </defs>
      <Ground />
      <path d="M28 6l20 7v14c0 13-8.5 22-20 27C16.5 49 8 40 8 27V13z" fill="url(#esc-s)" />
      <path d="M28 10l16 5.6V27c0 10.4-6.6 17.8-16 22-9.4-4.2-16-11.6-16-22V15.6z" fill="#fff" opacity="0.16" />
      <path d="M18.5 28.5l6.5 6.5 12.5-13" fill="none" stroke="#fff" strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" />
      <Coin x={47} y={46} r={10} id="esc-coin" />
    </svg>
  );
}

export function SellArt() {
  return (
    <svg {...SVG}>
      <defs>
        <linearGradient id="sell-b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#FB7185" /><stop offset="1" stopColor="#9F1239" /></linearGradient>
        <linearGradient id="sell-t" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#FEF3C7" /><stop offset="1" stopColor="#FCD34D" /></linearGradient>
      </defs>
      <Ground />
      <path d="M22 20v-4a10 10 0 0 1 20 0v4" fill="none" stroke="#881337" strokeWidth="3.4" strokeLinecap="round" />
      <path d="M12 20h40l-3 36H15z" fill="url(#sell-b)" />
      <path d="M12 20h40l-.6 7H12.6z" fill="#fff" opacity="0.18" />
      <g transform="rotate(-16 42 40)">
        <path d="M30 34h18l5 6-5 6H30z" fill="url(#sell-t)" stroke="#B45309" strokeWidth="0.8" />
        <circle cx="48.5" cy="40" r="1.6" fill="#B45309" />
        <text x="38" y="42.6" textAnchor="middle" fontSize="7" fontWeight="800" fill="#7C2D12" fontFamily="system-ui, sans-serif">₹</text>
      </g>
    </svg>
  );
}

export function TrueScanArt() {
  return (
    <svg {...SVG}>
      <defs>
        <linearGradient id="ts-b" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#0E7490" /><stop offset="0.5" stopColor="#22D3EE" /><stop offset="1" stopColor="#0E7490" /></linearGradient>
        <radialGradient id="ts-g" cx="40%" cy="35%" r="70%"><stop offset="0" stopColor="#FFFFFF" stopOpacity="0.9" /><stop offset="1" stopColor="#E0F2FE" stopOpacity="0.35" /></radialGradient>
      </defs>
      <Ground />
      <rect x="15" y="6" width="12" height="6" rx="2" fill="#155E75" />
      <path d="M13 14h16l3 6v34a3 3 0 0 1-3 3H13a3 3 0 0 1-3-3V20z" fill="url(#ts-b)" />
      <rect x="12.5" y="26" width="17" height="15" rx="2" fill="#F0FDFA" />
      <path d="M16 36c2-6 6-7 9-7-1 4-4 7-9 7z" fill="#16A34A" />
      <path d="M16 36l5-4" stroke="#fff" strokeWidth="0.8" />
      <circle cx="40" cy="36" r="11.5" fill="url(#ts-g)" stroke="#334155" strokeWidth="3.4" />
      <path d="M48.5 44.5l8.5 8.5" stroke="#334155" strokeWidth="5" strokeLinecap="round" />
      <path d="M35 36.5l3.6 3.6 6.6-7.4" fill="none" stroke="#16A34A" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function VehicleArt() {
  return (
    <svg {...SVG}>
      <defs>
        <linearGradient id="veh-c" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#60A5FA" /><stop offset="1" stopColor="#1D4ED8" /></linearGradient>
        <linearGradient id="veh-b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#34D399" /><stop offset="1" stopColor="#047857" /></linearGradient>
      </defs>
      <Ground />
      <rect x="4" y="27" width="32" height="21" rx="2" fill="#E2E8F0" />
      <Parcel x={7} y={35} w={12} h={11} id="veh-p1" />
      <Parcel x={21} y={31} w={12} h={15} id="veh-p2" />
      <path d="M36 32h12l8 9v9H36z" fill="url(#veh-c)" />
      <path d="M40 35h7l5 6H40z" fill="#DBEAFE" />
      <rect x="2" y="47" width="56" height="4" rx="2" fill="#334155" />
      <rect x="41" y="44.2" width="11" height="3.4" rx="0.8" fill="#FEF3C7" stroke="#B45309" strokeWidth="0.5" />
      <circle cx="14" cy="52" r="5" fill="#1F2937" /><circle cx="14" cy="52" r="2" fill="#CBD5E1" />
      <circle cx="46" cy="52" r="5" fill="#1F2937" /><circle cx="46" cy="52" r="2" fill="#CBD5E1" />
      {/* The registration checked: a green seal with a tick. */}
      <circle cx="47" cy="15" r="10" fill="url(#veh-b)" stroke="#fff" strokeWidth="2" />
      <path d="M42.5 15.2l3 3 6-6.4" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
