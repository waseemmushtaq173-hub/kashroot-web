/**
 * Lengths in KashForge.
 *
 * Every length in a document, a command and the geometry kernel is a plain
 * number of millimetres. Metres appear only where a person reads a result
 * (room volume in m³, for example) and are converted at that edge.
 *
 * These helpers turn what someone types into a checked millimetre value, and
 * a millimetre value back into text. They never guess: "12,5" is refused with
 * a message instead of silently becoming 125.
 */

/** A length in millimetres. A plain number, named so signatures say what they hold. */
export type Millimetres = number;

/** What a length field accepts unless it sets its own limits: 0.01 mm up to 1 km. */
export const DEFAULT_LENGTH_LIMITS = { minMm: 0.01, maxMm: 1_000_000 } as const;

/** Lengths are kept to the micrometre: plenty for buildings and machinery, and free of float noise such as 12000.000000001. */
export const LENGTH_DECIMALS = 3;

const UNIT_TO_MM = { mm: 1, cm: 10, m: 1000 } as const;
export type LengthUnit = keyof typeof UNIT_TO_MM;

export type LengthResult = { ok: true; mm: Millimetres } | { ok: false; error: string };

export interface LengthRules {
  minMm?: number;
  maxMm?: number;
  /** Zero is refused by default: a wall, a door or a chamber cannot be 0 mm. */
  allowZero?: boolean;
  /** For coordinates rather than sizes. Pass a negative minMm with it. */
  allowNegative?: boolean;
}

/** Round to the micrometre and turn -0 into 0, so nothing ever shows "-0 mm". */
export function roundMm(mm: number): number {
  const factor = 10 ** LENGTH_DECIMALS;
  const r = Math.round(mm * factor) / factor;
  return r === 0 ? 0 : r;
}

/** Spaces people use between digit groups: normal, no-break, thin and narrow no-break. */
const GROUP_SPACES = /[\s   ]/g;
const UNIT_SUFFIX = /(mm|cm|m)$/;
const NUMBER_SHAPE = /^\d[\d,]*(\.\d+)?$|^\.\d+$/;

/**
 * Commas are accepted only as digit grouping, in the Western (12,000) or
 * Indian (1,20,000) style. Anything else ("12,5", "1,2345") is ambiguous.
 */
function commasAreGrouping(integerPart: string): boolean {
  if (!integerPart.includes(',')) return true;
  const groups = integerPart.split(',');
  const last = groups[groups.length - 1];
  if (groups[0].length === 0 || last.length !== 3) return false;
  return groups.slice(1, -1).every((g) => g.length === 2 || g.length === 3);
}

/**
 * Read a length someone typed. Accepts "12000", "12 000", "12,000",
 * "1,20,000", "12.5", and a unit: "12 m", "250 cm", "40 mm" (millimetres when
 * no unit is given).
 */
export function parseLength(input: string, rules: LengthRules = {}): LengthResult {
  const minMm = rules.minMm ?? DEFAULT_LENGTH_LIMITS.minMm;
  const maxMm = rules.maxMm ?? DEFAULT_LENGTH_LIMITS.maxMm;
  let text = input.trim().toLowerCase().replace(GROUP_SPACES, '');

  if (text.length === 0) return { ok: false, error: 'Enter a length, for example 12000 mm.' };
  let sign = 1;
  if (/^[-−]/.test(text)) {
    if (!rules.allowNegative) return { ok: false, error: 'A length cannot be negative.' };
    sign = -1;
    text = text.slice(1);
  }

  const unitMatch = UNIT_SUFFIX.exec(text);
  const unit: LengthUnit = unitMatch ? (unitMatch[1] as LengthUnit) : 'mm';
  const numberText = unitMatch ? text.slice(0, -unitMatch[1].length) : text;

  if (!NUMBER_SHAPE.test(numberText)) {
    return { ok: false, error: 'Enter a number, for example 12000 or 12 m.' };
  }
  const [integerPart] = numberText.split('.');
  if (!commasAreGrouping(integerPart)) {
    return { ok: false, error: 'Use a dot for decimals, for example 12.5. Commas only group thousands.' };
  }

  const value = Number(numberText.replace(/,/g, ''));
  if (!Number.isFinite(value)) return { ok: false, error: 'Enter a number, for example 12000 or 12 m.' };

  const mm = roundMm(sign * value * UNIT_TO_MM[unit]);
  if (mm === 0) {
    return rules.allowZero ? { ok: true, mm: 0 } : { ok: false, error: 'A length must be more than 0 mm.' };
  }
  if (mm < minMm) return { ok: false, error: `A length must be at least ${formatMm(minMm)}.` };
  if (mm > maxMm) return { ok: false, error: `A length must be at most ${formatMm(maxMm)}.` };
  return { ok: true, mm };
}

export interface AmountRules {
  min: number;
  max: number;
  /** Whole numbers only, for counts. */
  whole?: boolean;
  /** A unit people may type after the number, such as "kg". */
  unit?: string;
  /** What the quantity is, for messages: "bins high", "kg". */
  noun: string;
}

export type AmountResult = { ok: true; value: number } | { ok: false; error: string };

/**
 * Read a plain quantity someone typed: a count ("6", "1,200") or a weight
 * ("350", "350 kg"). Grouping commas are read as for lengths.
 */
export function parseAmount(input: string, rules: AmountRules): AmountResult {
  const text = input.trim().toLowerCase().replace(GROUP_SPACES, '');
  const numberText = rules.unit && text.endsWith(rules.unit) ? text.slice(0, -rules.unit.length) : text;
  const example = rules.whole ? 'a whole number, for example 6' : `a number, for example ${formatNumber(rules.max / 4)}`;
  if (numberText.length === 0 || !NUMBER_SHAPE.test(numberText)) return { ok: false, error: `Enter ${example}.` };
  if (!commasAreGrouping(numberText.split('.')[0])) return { ok: false, error: 'Use a dot for decimals. Commas only group thousands.' };
  const value = Number(numberText.replace(/,/g, ''));
  if (!Number.isFinite(value)) return { ok: false, error: `Enter ${example}.` };
  if (rules.whole && !Number.isInteger(value)) return { ok: false, error: `Enter ${example}.` };
  if (value < rules.min || value > rules.max) return { ok: false, error: `Enter ${formatNumber(rules.min)} to ${formatNumber(rules.max)} ${rules.noun}.` };
  return { ok: true, value: Math.round(value * 1000) / 1000 };
}

/** A number with Indian digit grouping (1,20,000) and at most three decimals. */
export function formatNumber(value: number, maxDecimals: number = LENGTH_DECIMALS): string {
  return roundMm(value).toLocaleString('en-IN', { maximumFractionDigits: maxDecimals, minimumFractionDigits: 0 });
}

/** "12,000 mm" */
export function formatMm(mm: Millimetres, maxDecimals: number = LENGTH_DECIMALS): string {
  return `${formatNumber(mm, maxDecimals)} mm`;
}

export function mmToM(mm: Millimetres): number {
  return mm / UNIT_TO_MM.m;
}

export type AngleResult = { ok: true; deg: number } | { ok: false; error: string };

/** Read an angle in degrees: "90", "-45", "22.5°" or "30 deg". */
export function parseAngle(input: string, minDeg = -360, maxDeg = 360): AngleResult {
  const text = input.trim().toLowerCase().replace(/−/g, '-').replace(/\s+/g, '').replace(/(°|deg)$/, '');
  if (text.length === 0) return { ok: false, error: 'Enter an angle in degrees, for example 90.' };
  if (!/^-?(\d+(\.\d+)?|\.\d+)$/.test(text)) return { ok: false, error: 'Enter an angle in degrees, for example 90 or -45.' };
  const deg = Math.round(Number(text) * 1000) / 1000;
  if (deg < minDeg || deg > maxDeg) return { ok: false, error: `An angle must be between ${minDeg}° and ${maxDeg}°.` };
  return { ok: true, deg: deg === 0 ? 0 : deg };
}

export function formatAngle(deg: number): string {
  return `${formatNumber(deg)}°`;
}

/** A volume given in mm³, in the unit a person reads most easily: m³ for rooms, litres for tanks, cm³ for small parts. */
export function formatVolume(mm3: number): string {
  // Measured volumes carry rounding noise: a cube 1 m a side measures a hair under 1e9 mm³ and is still 1 m³.
  const v = Math.abs(mm3) * (1 + 1e-9);
  if (v >= 1e9) return `${formatNumber(mm3 / 1e9)} m³`;
  if (v >= 1e6) return `${formatNumber(mm3 / 1e6)} L`;
  return `${formatNumber(mm3 / 1e3)} cm³`;
}

/** An area given in mm², in m² from one square metre up and in cm² below. */
export function formatArea(mm2: number): string {
  if (Math.abs(mm2) * (1 + 1e-9) >= 1e6) return `${formatNumber(mm2 / 1e6)} m²`;
  return `${formatNumber(mm2 / 1e2)} cm²`;
}
