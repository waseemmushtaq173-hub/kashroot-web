'use client';

/**
 * The buttons over the walk inside: big arrows to walk and turn, look up and
 * down (hold to keep going), "Go to floor" in a chamber with floors, the
 * small map with "you are here", and a mark in the middle of the view — the
 * place it rests on can be chosen with one tap.
 *
 * On phones every page is laid out 800px wide and shown shrunk to fit
 * (app/layout viewport), so the buttons grow by as much as the page is
 * shrunk: they stay at least 44px under a finger.
 */
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { ArrowDown, ArrowUp, Check, ChevronsDown, ChevronsUp, Footprints, MapPin, Ruler, RotateCcw, RotateCw } from 'lucide-react';

import { FOOT, type SizeUnit } from '@/lib/coldLayout';

/** How much this phone shrinks the page (1 on a computer, about 2 on a phone; less when pinched in). */
export function usePageZoom(): number {
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv || !window.matchMedia('(pointer: coarse)').matches) return;
    const read = () => setZoom(Math.min(2.4, Math.max(1, 1 / (vv.scale || 1))));
    read();
    vv.addEventListener('resize', read);
    return () => vv.removeEventListener('resize', read);
  }, []);
  return zoom;
}

/** What is held down right now (buttons or keys). */
export interface WalkInput {
  fwd: boolean;
  back: boolean;
  turnL: boolean;
  turnR: boolean;
  left: boolean;
  right: boolean;
  up: boolean;
  down: boolean;
}
export const noInput = (): WalkInput => ({ fwd: false, back: false, turnL: false, turnR: false, left: false, right: false, up: false, down: false });

/** Where the visitor is, in words, and the floors of the chamber they stand in. */
export interface Where {
  text: string;
  chamber: number;
  level: number;
  floors: number;
}

/** The place the mark in the middle rests on. */
export interface Target {
  key: string;
  text: string;
  /** It can be chosen (booking) or looked at (owner). */
  can: boolean;
  chosen: boolean;
}

/** The measure tool's reading (metres, to the centimetre). */
export interface Measure {
  /** Straight ahead to the first wall or stack on your floor. */
  ahead: { d: number; what: 'wall' | 'stack' } | null;
  /** From the mark you set to where you stand (along the floor); null before a mark. */
  fromMark: number | null;
  /** Floors between you and the mark (0: the same floor). */
  floorsApart: number;
}

/** "3.05 m", or "10.0 ft (3.05 m)" in a store measured in feet. */
export function measureText(m: number, unit: SizeUnit): string {
  return unit === 'ft' ? `${(m / FOOT).toFixed(1)} ft (${m.toFixed(2)} m)` : `${m.toFixed(2)} m`;
}

/** Held down, a button keeps working (walk, turn, look) until it is let go. */
export type Press = (k: keyof WalkInput, on: boolean) => void;

function Hold({ press, k, label, size, children }: { press: Press; k: keyof WalkInput; label: string; size: CSSProperties; children: ReactNode }) {
  const set = (on: boolean) => press(k, on);
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      style={size}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        set(true);
      }}
      onPointerUp={() => set(false)}
      onPointerCancel={() => set(false)}
      onLostPointerCapture={() => set(false)}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          set(true);
        }
      }}
      onKeyUp={() => set(false)}
      onBlur={() => set(false)}
      className="pointer-events-auto grid cursor-pointer touch-none select-none place-items-center rounded-2xl bg-white/90 text-slate-900 shadow-lg ring-1 ring-slate-900/15 backdrop-blur transition active:scale-95 active:bg-forest-soft"
    >
      {children}
    </button>
  );
}

/**
 * The walk joystick: one round pad, as in a game. Put a thumb on it and slide: up walks forward, down walks back, left and
 * right turn — any mix at once (up and left walks forward while turning). Let go and you stop. The four directions are also
 * buttons for the keyboard and screen readers (Enter or Space held down).
 */
function Joystick({ press, size }: { press: Press; size: number }) {
  const pad = useRef<HTMLDivElement>(null);
  const [knob, setKnob] = useState({ x: 0, y: 0, on: false });
  const held = useRef<Record<string, boolean>>({});
  const set = (k: keyof WalkInput, on: boolean) => {
    if (Boolean(held.current[k]) === on) return;
    held.current[k] = on;
    press(k, on);
  };
  const steer = (clientX: number, clientY: number) => {
    const r = pad.current?.getBoundingClientRect();
    if (!r) return;
    const radius = r.width / 2;
    let dx = (clientX - (r.left + radius)) / radius;
    let dy = (clientY - (r.top + radius)) / radius;
    const len = Math.hypot(dx, dy);
    if (len > 1) {
      dx /= len;
      dy /= len;
    }
    const dead = 0.28;
    set('fwd', dy < -dead);
    set('back', dy > dead);
    set('turnL', dx < -dead);
    set('turnR', dx > dead);
    setKnob({ x: dx * radius * 0.55, y: dy * radius * 0.55, on: true });
  };
  const stop = () => {
    for (const k of ['fwd', 'back', 'turnL', 'turnR'] as const) set(k, false);
    setKnob({ x: 0, y: 0, on: false });
  };
  const key = (k: keyof WalkInput) => ({
    onKeyDown: (e: ReactKeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        set(k, true);
      }
    },
    onKeyUp: () => set(k, false),
    onBlur: () => set(k, false),
  });
  const dir = (k: keyof WalkInput, label: string, at: CSSProperties, icon: ReactNode) => (
    <button type="button" aria-label={label} title={label} tabIndex={0} {...key(k)} style={at} className="pointer-events-none absolute grid h-1/3 w-1/3 place-items-center rounded-full text-white/85 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white">
      {icon}
    </button>
  );
  const ic = { width: Math.round(size * 0.12), height: Math.round(size * 0.12) };
  return (
    <div
      ref={pad}
      role="group"
      aria-label="Walk"
      data-joystick
      style={{ width: size, height: size }}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        steer(e.clientX, e.clientY);
      }}
      onPointerMove={(e) => {
        if (knob.on || e.buttons) steer(e.clientX, e.clientY);
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onContextMenu={(e) => e.preventDefault()}
      className="pointer-events-auto relative touch-none select-none rounded-full bg-slate-950/55 shadow-2xl ring-2 ring-white/40 backdrop-blur-md"
    >
      {dir('fwd', 'Walk forward', { left: '33.3%', top: 0 }, <ArrowUp style={ic} aria-hidden />)}
      {dir('back', 'Walk back', { left: '33.3%', bottom: 0 }, <ArrowDown style={ic} aria-hidden />)}
      {dir('turnL', 'Turn left', { left: 0, top: '33.3%' }, <RotateCcw style={ic} aria-hidden />)}
      {dir('turnR', 'Turn right', { right: 0, top: '33.3%' }, <RotateCw style={ic} aria-hidden />)}
      {/* The thumb knob: it follows the finger, and springs back when let go. */}
      <span
        aria-hidden
        className={`pointer-events-none absolute left-1/2 top-1/2 grid -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-gradient-to-b from-white to-slate-200 shadow-lg ring-2 ring-white ${knob.on ? '' : 'transition-transform duration-150'}`}
        style={{ width: size * 0.36, height: size * 0.36, transform: `translate(calc(-50% + ${knob.x}px), calc(-50% + ${knob.y}px))` }}
      >
        <Footprints className="text-forest-deep" style={{ width: size * 0.13, height: size * 0.13 }} />
      </span>
    </div>
  );
}

export function WalkHud({
  press,
  where,
  onFloor,
  target,
  onChoose,
  mapRef,
  mode,
  zoom = 1,
  unit = 'm',
  measure = null,
  onMeasure,
  onMark,
}: {
  press: Press;
  where: Where;
  onFloor: (n: number) => void;
  target: Target | null;
  onChoose: () => void;
  mapRef: RefObject<HTMLCanvasElement | null>;
  mode: 'book' | 'owner' | 'view';
  /** How much the page is shrunk on this phone (usePageZoom). */
  zoom?: number;
  unit?: SizeUnit;
  /** The measure tool's reading (null: off). */
  measure?: Measure | null;
  onMeasure?: (on: boolean) => void;
  onMark?: () => void;
}) {
  const z = Math.min(2.2, Math.max(1, zoom * 0.95));
  const btn = Math.round(52 * z);
  const size: CSSProperties = { width: btn, height: btn };
  const icon = { width: Math.round(24 * z), height: Math.round(24 * z) };
  return (
    <div className="pointer-events-none absolute inset-0 z-10">
      {/* The small map, and where you are */}
      <div className="absolute left-2 top-2" style={{ width: Math.round(150 * Math.min(z, 1.7)) }}>
        <canvas ref={mapRef} aria-hidden className="block aspect-square w-full rounded-xl shadow-lg ring-1 ring-slate-900/20" />
        <p role="status" aria-live="polite" className="mt-1 rounded-lg bg-slate-900/85 px-2 py-1 font-semibold leading-snug text-white" style={{ fontSize: Math.round(11 * Math.min(z, 1.7)) }}>
          {where.text}
        </p>
      </div>

      {/* Right, at the top: the measure tool (straight ahead, and from your mark), then the floors of the chamber you are in */}
      <div className="absolute right-2 top-2 flex flex-col items-end gap-1.5">
        {onMeasure && (
          <div className="flex flex-col items-end gap-1.5">
            <div className="flex flex-col items-end gap-1.5">
              <button
                type="button"
                onClick={() => onMeasure(!measure)}
                aria-pressed={Boolean(measure)}
                style={{ minHeight: Math.round(44 * z), fontSize: Math.round(13 * z) }}
                className={`pointer-events-auto inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-3 font-bold shadow-lg ring-1 transition ${measure ? 'bg-forest text-white ring-forest' : 'bg-white/90 text-slate-900 ring-slate-900/15 hover:bg-forest-soft'}`}
              >
                <Ruler style={{ width: Math.round(18 * z), height: Math.round(18 * z) }} aria-hidden />
                {measure ? 'Stop measuring' : 'Measure'}
              </button>
              {measure && onMark && (
                <button
                  type="button"
                  onClick={onMark}
                  style={{ minHeight: Math.round(44 * z), fontSize: Math.round(13 * z) }}
                  className="pointer-events-auto inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-white/90 px-3 font-bold text-slate-900 shadow-lg ring-1 ring-slate-900/15 transition hover:bg-forest-soft"
                >
                  <MapPin style={{ width: Math.round(18 * z), height: Math.round(18 * z) }} aria-hidden />
                  {measure.fromMark === null ? 'Mark here' : 'Mark again'}
                </button>
              )}
            </div>
            {measure && (
              <p data-measure role="status" aria-live="polite" className="max-w-[min(15rem,46vw)] rounded-lg bg-forest-deep/90 px-3 py-1.5 text-right font-semibold leading-snug text-white shadow-lg" style={{ fontSize: Math.round(12 * Math.min(z, 1.7)) }}>
                <span data-measure-ahead={measure.ahead?.d ?? ''}>{measure.ahead ? `Ahead: ${measureText(measure.ahead.d, unit)} to the ${measure.ahead.what === 'stack' ? 'stack' : 'wall'}` : 'Ahead: open space'}</span>
                <br />
                <span data-measure-mark={measure.fromMark ?? ''}>
                  {measure.fromMark === null ? 'Tap “Mark here”, then walk: the distance shows here.' : `From your mark: ${measureText(measure.fromMark, unit)}${measure.floorsApart ? ` (${Math.abs(measure.floorsApart)} floor${Math.abs(measure.floorsApart) === 1 ? '' : 's'} ${measure.floorsApart > 0 ? 'up' : 'down'})` : ''}`}
                </span>
              </p>
            )}
          </div>
        )}

        {where.floors > 1 && (
          <div role="group" aria-label="Go to a floor" className="flex flex-col items-end gap-1.5">
            {Array.from({ length: where.floors }, (_, i) => where.floors - i).map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => onFloor(n)}
                aria-pressed={where.level === n}
                style={{ minHeight: Math.round(44 * z), fontSize: Math.round(14 * z) }}
                className={`pointer-events-auto cursor-pointer rounded-xl px-3 font-bold shadow-lg ring-1 transition ${where.level === n ? 'bg-forest text-white ring-forest' : 'bg-white/90 text-slate-900 ring-slate-900/15 hover:bg-forest-soft'}`}
              >
                {where.level === n ? `Floor ${n} · here` : `Go to floor ${n}`}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* The mark in the middle and the place it rests on */}
      <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" aria-hidden>
        <span className="block rounded-full border-[3px] border-white shadow-[0_0_0_2px_rgba(15,23,42,0.55)]" style={{ width: Math.round(24 * z), height: Math.round(24 * z) }} />
      </div>
      {target && (
        <p data-walk-target className="absolute left-1/2 w-max max-w-[86%] -translate-x-1/2 rounded-xl bg-slate-900/88 px-3 py-1.5 text-center font-semibold text-white shadow-lg" style={{ top: `calc(50% - ${Math.round(58 * z)}px)`, fontSize: Math.round(12 * z) }}>
          {target.text}
        </p>
      )}

      {/* Walk and turn: the joystick */}
      <div className="absolute bottom-2 left-2">
        <Joystick press={press} size={Math.round(132 * z)} />
      </div>

      {/* Look up and down, and choose */}
      <div className="absolute bottom-2 right-2 flex flex-col items-end gap-1.5">
        {target?.can && mode !== 'view' && (
          <button
            type="button"
            onClick={onChoose}
            style={{ minHeight: btn, fontSize: Math.round(14 * z) }}
            className={`pointer-events-auto inline-flex cursor-pointer items-center gap-2 rounded-2xl px-4 font-bold text-white shadow-lg transition active:scale-95 ${target.chosen ? 'bg-slate-700' : 'bg-forest hover:bg-forest'}`}
          >
            <Check style={icon} aria-hidden />
            {mode === 'owner' ? 'Who is on this place?' : target.chosen ? 'Remove from my choice' : 'Choose this place'}
          </button>
        )}
        <div role="group" aria-label="Look" className="flex flex-col gap-1.5">
          <Hold press={press} k="up" label="Look up" size={size}><ChevronsUp style={icon} aria-hidden /></Hold>
          <Hold press={press} k="down" label="Look down" size={size}><ChevronsDown style={icon} aria-hidden /></Hold>
        </div>
      </div>
    </div>
  );
}
