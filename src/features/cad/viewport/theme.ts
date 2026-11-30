/**
 * Viewport colours. Kashroot's indigo marks hover and selection; axes use
 * the usual CAD convention (X red, Y green, Z blue).
 */
export const VIEWPORT_COLORS = {
  background: '#F3F4F8',
  gridCell: '#CDD0DE',
  gridSection: '#A3A8C2',
  axisX: '#D1453B',
  axisY: '#2F9E44',
  axisZ: '#2563EB',
  datum: '#8087AD',
  datumHover: '#6358E0',
  datumSelected: '#3730A3',
  solid: '#C8CCDB',
  solidHover: '#B4B6EE',
  solidSelected: '#8F88F0',
  edge: '#2A2D45',
  edgeSelected: '#2A238C',
  sketch: '#6358E0',
  sketchEdge: '#3730A3',
  /** Cold-store chambers: pale panels, wooden bins, a painted walkway and grey-blue cooling units. */
  panel: '#E4E8EF',
  bin: '#C9A47A',
  binEdge: '#6E5235',
  aisle: '#E6D58A',
  cooler: '#93A7BE',
  /** Cardboard apple cartons, and racking in the booking site's forest-green powder coat. */
  carton: '#D8BD8F',
  rack: '#2F6B4F',
} as const;

/** Name of the group "Fit view" frames. Everything that belongs to the model goes inside it. */
export const FIT_ROOT_NAME = 'cad-fit-root';

/** A press that moves further than this before release is an orbit or pan, not a click. */
export const CLICK_TOLERANCE_PX = 4;
