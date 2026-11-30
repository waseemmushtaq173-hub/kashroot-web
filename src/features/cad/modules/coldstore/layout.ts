/**
 * What stands inside a KashForge chamber, and the figures for it.
 *
 * The stacks are laid out by lib/coldLayout's planChamber: the same rules
 * the owner wizard and the booking site's chamber map use (air gaps at the
 * walls and under the ceiling, gaps between stacks, a walkway in from the
 * door, clear floor inside it), so a chamber designed here is stacked the
 * way Kashroot stacks a real one. coldLayout works in metres; KashForge in
 * millimetres. The conversion happens only in this file.
 *
 * Runs in the page, not the geometry worker: the bins are drawn as copies
 * of one bin, not built in OpenCASCADE.
 *
 * Nothing here estimates refrigeration load or thermal performance. Tonnes
 * appear only from the kg per bin the designer enters.
 */
import { chamberBoxes, coolerBoxes, panelVolumeMm3, type ChamberParams } from '@/features/cad/documents/chamber';
import { buildingVolumeMm3, storeChamber, storeVolumeMm3, type StoreArrangement, type StoreParams } from '@/features/cad/documents/store';
import { formatArea, formatNumber, formatVolume } from '@/features/cad/types/units';
import { layersText, planOf, type ChamberPlan, type ChamberSize } from '@/lib/coldLayout';

const M = 1000;
/** Metres from coldLayout (rounded there to the millimetre) back to millimetres, without float dust. */
const toMm = (m: number) => Math.round(m * M * 1000) / 1000;
const metres = (mm: number) => `${formatNumber(mm / M)} m`;

/** Above this many bins the view draws whole stacks, not every bin. */
export const MAX_DRAWN_BINS = 20_000;

type Box = { min: [number, number, number]; max: [number, number, number] };

/** The chamber in coldLayout's terms: metres, with one bin as both the box and the base it stands on. */
export function chamberSize(p: ChamberParams): ChamberSize {
  return {
    unit: 'm',
    length: p.length / M,
    width: p.width / M,
    height: p.height / M,
    box: { l: p.binL / M, w: p.binW / M, h: p.binH / M },
    place: { l: p.binL / M, w: p.binW / M },
    base: 0,
    aisle: p.aisle / M,
    wallGap: p.wallGap / M,
    stackGap: p.stackGap / M,
    topGap: p.topGap / M,
    doorGap: p.doorGap / M,
    ...(p.stackHigh > 0 ? { boxes: p.stackHigh } : {}),
    door: { at: p.doorAt / M, width: p.doorWidth / M, height: p.doorHeight / M },
    stackOf: 'bin',
  };
}

export interface ChamberLayout {
  plan: ChamberPlan;
  /** One bin's size along X, Y and Z, mm (bins may be turned to fit more). */
  bin: [number, number, number];
  /** Each stack's lowest corner, mm, in world coordinates. */
  stacks: [number, number, number][];
  binsPerStack: number;
  bins: number;
  /** The walkway on the floor, mm; null when there is none. */
  aisle: Box | null;
  coolers: Box[];
  /** Too many bins to draw one by one: the view draws whole stacks. */
  drawStacks: boolean;
  /** Why no stacks fit, from coldLayout. */
  problems: string[];
  /** Things the designer should know: space left over, cooling units over the stacks, a narrow door. */
  notes: string[];
}

export function chamberLayout(p: ChamberParams): ChamberLayout {
  const plan = planOf(chamberSize(p));
  const { inner } = chamberBoxes(p);
  const [ox, oy, oz] = inner.min;
  const bin: [number, number, number] = [toMm(plan.placeW), toMm(plan.placeD), p.binH];
  const stacks: [number, number, number][] = [];
  for (const rowY of plan.rowZ) for (const colX of plan.colX) stacks.push([ox + toMm(colX), oy + toMm(rowY), oz]);
  const binsPerStack = plan.boxesPerPlace;
  const bins = stacks.length * binsPerStack;
  const aisle: Box | null = plan.aisleX ? { min: [ox + toMm(plan.aisleX[0]), oy, oz], max: [ox + toMm(plan.aisleX[1]), inner.max[1], oz] } : null;
  const coolers = coolerBoxes(p);

  const notes = [...plan.notes];
  if (p.doorWidth < Math.min(p.binL, p.binW)) notes.push(`A bin is ${formatNumber(Math.min(p.binL, p.binW))} mm across at its narrowest, but the door is only ${formatNumber(p.doorWidth)} mm wide.`);
  // Cooling units hang under the ceiling at the back wall: a stack that reaches under one must stay below it.
  const stackTop = oz + binsPerStack * p.binH;
  const clash = coolers.some((c) => stacks.some(([x, y]) => x < c.max[0] && x + bin[0] > c.min[0] && y + bin[1] > c.min[1] && stackTop > c.min[2]));
  if (clash) {
    const over = stackTop - Math.min(...coolers.map((c) => c.min[2]));
    notes.push(`The back stacks stand ${formatNumber(over)} mm higher than the underside of the cooling units they reach under. Stack lower, or move the stacks off the back wall (a larger air gap there).`);
  }
  return { plan, bin, stacks, binsPerStack, bins, aisle, coolers, drawStacks: bins > MAX_DRAWN_BINS, problems: plan.problems, notes };
}

export interface Figure {
  label: string;
  value: string;
  /** How the value is worked out, in numbers. */
  formula: string;
}

/**
 * The chamber's figures, each with how it is worked out. `panelVolumeMm3`
 * is OpenCASCADE's measurement of the built panels, when there is one.
 */
export function chamberFigures(p: ChamberParams, layout: ChamberLayout, panelVolume?: number): Figure[] {
  const { plan } = layout;
  const insideArea = p.length * p.width;
  const insideVolume = insideArea * p.height;
  const figures: Figure[] = [
    { label: 'Floor area inside', value: formatArea(insideArea), formula: `${metres(p.length)} × ${metres(p.width)}` },
    { label: 'Volume inside', value: formatVolume(insideVolume), formula: `${metres(p.length)} × ${metres(p.width)} × ${metres(p.height)}` },
  ];
  if (layout.problems.length === 0) {
    const across = plan.aisleAfter !== null ? `${plan.aisleAfter} left of the walkway and ${plan.cols - plan.aisleAfter} right` : `${plan.cols} across`;
    const clear = p.height - p.topGap;
    const stackFormula =
      p.stackHigh > 0
        ? `Set to ${p.stackHigh}; up to ${plan.fits} fit under the ceiling`
        : `${metres(clear)} clear under the air gap ÷ ${metres(p.binH)} a bin, whole bins only`;
    const binVolume = p.binL * p.binW * p.binH;
    figures.push(
      { label: 'Stacks', value: formatNumber(layout.stacks.length), formula: `${plan.rows} rows from the door × ${plan.cols} stacks (${across})` },
      // planChamber names what a stack is made of only for counted floors; here it is always bins.
      { label: 'Bins in a stack', value: layersText({ ...plan, stackOf: 'bin' }), formula: stackFormula },
      { label: 'Bins', value: formatNumber(layout.bins), formula: `${formatNumber(layout.stacks.length)} stacks × ${layout.binsPerStack}` },
      {
        label: 'Room the bins take',
        value: `${formatNumber((100 * layout.bins * binVolume) / insideVolume, 1)}%`,
        formula: `${formatNumber(layout.bins)} × ${formatVolume(binVolume)} = ${formatVolume(layout.bins * binVolume)} of ${formatVolume(insideVolume)}`,
      },
      p.kgPerBin > 0
        ? { label: 'Weight stored', value: `${formatNumber((layout.bins * p.kgPerBin) / 1000, 1)} t`, formula: `${formatNumber(layout.bins)} bins × ${formatNumber(p.kgPerBin)} kg` }
        : { label: 'Weight stored', value: '—', formula: 'Enter the kg in one bin to see tonnes.' },
    );
  }
  const t = p.wall;
  figures.push({
    label: 'Panels',
    value: formatVolume(panelVolume ?? panelVolumeMm3(p)),
    formula: `${metres(p.width + 2 * t)} × ${metres(p.length + 2 * t)} × ${metres(p.floor + p.height + t)} outside, less the room, less the door opening (${metres(p.doorWidth)} × ${metres(p.doorHeight)} × ${metres(t)})${panelVolume === undefined ? '' : '. Measured by OpenCASCADE.'}`,
  });
  return figures;
}

/**
 * A cold store's figures, each with how it is worked out. Every chamber is
 * alike, so one chamber's layout counts for each; chambers that do not fit
 * are left out of the totals and named.
 */
export function storeFigures(p: StoreParams, arrangement: StoreArrangement, panelVolume?: number): Figure[] {
  const one = chamberLayout(storeChamber(p));
  const standing = arrangement.placements.filter((pl) => pl.fits).length;
  const buildingArea = p.bLength * p.bWidth;
  const chamberArea = p.length * p.width;
  const figures: Figure[] = [
    { label: 'Building floor inside', value: formatArea(buildingArea), formula: `${metres(p.bLength)} × ${metres(p.bWidth)}` },
    {
      label: 'Chambers',
      value: standing === p.count ? formatNumber(p.count) : `${standing} of ${p.count}`,
      formula: `${STORE_SIDE_WORDS[p.sides]}${standing === p.count ? '' : `; ${p.count - standing} do not fit`}`,
    },
    { label: 'Chamber floor inside', value: formatArea(standing * chamberArea), formula: `${standing} × ${metres(p.length)} × ${metres(p.width)}, ${formatNumber((100 * standing * chamberArea) / buildingArea, 1)}% of the building` },
  ];
  if (one.problems.length === 0) {
    figures.push({ label: 'Bins', value: formatNumber(standing * one.bins), formula: `${standing} chambers × ${formatNumber(one.bins)} (${formatNumber(one.stacks.length)} stacks × ${one.binsPerStack})` });
    figures.push(
      p.kgPerBin > 0
        ? { label: 'Weight stored', value: `${formatNumber((standing * one.bins * p.kgPerBin) / 1000, 1)} t`, formula: `${formatNumber(standing * one.bins)} bins × ${formatNumber(p.kgPerBin)} kg` }
        : { label: 'Weight stored', value: '—', formula: 'Enter the kg in one bin to see tonnes.' },
    );
  }
  figures.push({
    label: 'Panels',
    value: formatVolume(panelVolume ?? storeVolumeMm3(p)),
    formula: `Building ${formatVolume(buildingVolumeMm3(p))} + ${p.count} chambers × ${formatVolume(panelVolumeMm3(storeChamber(p)))}${panelVolume === undefined ? '' : '. Measured by OpenCASCADE.'}`,
  });
  return figures;
}

const STORE_SIDE_WORDS: Record<StoreParams['sides'], string> = {
  both: 'On both sides of the passage',
  left: 'On the left of the passage',
  right: 'On the right of the passage',
  lbank: 'Four on the left, the rest along the far wall',
};
