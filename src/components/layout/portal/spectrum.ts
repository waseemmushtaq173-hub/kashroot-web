/**
 * The quiet palette of the phone menus (a portal's side panel, the Tracking menu): every entry gets a pale chip behind its icon
 * and a tint when it is open, in two KashRoot tones taken in turn, blush wine and champagne gold. Calm on a warm ivory panel:
 * no rainbow, nothing shouts. Class names are written out so Tailwind keeps them.
 */
export const SPECTRUM = [
  { chip: 'bg-[#F7E8EC] text-[#7A1838]', on: 'bg-[#FBF1F3] ring-[#E9C9D2]' },
  { chip: 'bg-[#F6ECD8] text-[#7A5A24]', on: 'bg-[#FBF5EA] ring-[#E6D3B0]' },
] as const;

/** The thin line along the top of a light panel: wine fading into champagne gold and back. */
export const ACCENT_LINE = 'h-1 w-full bg-[linear-gradient(90deg,#7A1838,#C6A45B_50%,#7A1838)]';

/** The gentle tint behind a light panel: warm ivory. */
export const PANEL_TINT = 'bg-[linear-gradient(180deg,#FFFCF7_0%,#FBF6EE_55%,#F8F0E4_100%)]';
