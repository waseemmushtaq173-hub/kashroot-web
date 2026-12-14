'use client';

/**
 * The season ticket's moving background (home page): the valley's season
 * photographs crossfade one into the next every 7 s, each with a slow zoom,
 * opening on this season's photo. The same slideshow the home page had behind
 * its whole hero, now inside the ticket.
 *
 *   - The incoming photo fades in above the outgoing one, which stays fully
 *     shown underneath, so there is no dip to the ticket's dark ground.
 *   - Only the photo shown, the one fading out and the next one are loaded.
 *   - It stops while the tab is hidden, and for anyone who asks for reduced
 *     motion (no zoom, no changing photos: this season's stays).
 *   - Moving content that lasts more than 5 s can be paused (WCAG 2.2.2): the
 *     small round button in the ticket's top corner.
 */
import Image from 'next/image';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Pause, Play } from 'lucide-react';

import { SEASON_SLIDES, type SeasonId } from '@/lib/seasons';

const EVERY_MS = 7000;

function subscribeVisibility(onChange: () => void) {
  document.addEventListener('visibilitychange', onChange);
  return () => document.removeEventListener('visibilitychange', onChange);
}
const pageVisible = () => document.visibilityState === 'visible';

const REDUCE = '(prefers-reduced-motion: reduce)';
function subscribeMotion(onChange: () => void) {
  const q = window.matchMedia(REDUCE);
  q.addEventListener('change', onChange);
  return () => q.removeEventListener('change', onChange);
}
const reducedMotion = () => window.matchMedia(REDUCE).matches;

export function TicketPhotos({ season }: { season: SeasonId }) {
  const slides = SEASON_SLIDES;
  const [first] = useState(() => Math.max(0, slides.findIndex((s) => s.season === season)));
  const [{ active, previous }, setShown] = useState({ active: first, previous: first });
  const [paused, setPaused] = useState(false);
  const visible = useSyncExternalStore(subscribeVisibility, pageVisible, () => true);
  const still = useSyncExternalStore(subscribeMotion, reducedMotion, () => false);
  const running = !paused && visible && !still && slides.length > 1;

  useEffect(() => {
    if (!running) return;
    const timer = window.setTimeout(() => setShown((s) => ({ active: (s.active + 1) % slides.length, previous: s.active })), EVERY_MS);
    return () => window.clearTimeout(timer);
  }, [active, running, slides.length]);

  return (
    <>
      {/* z-0: its own layer, so the photos (z-10 inside it, while they cross) stay under the ticket's shade and words. */}
      <div aria-hidden className="absolute inset-0 z-0 overflow-hidden">
        {slides.map((slide, i) =>
          // Load only the photo shown, the one fading out and the next one (only the one shown when the photos stay still).
          i !== active && (still || (i !== previous && i !== (active + 1) % slides.length)) ? null : (
            <div
              key={slide.key}
              className={`absolute inset-0 transition-opacity duration-[1600ms] ease-in-out motion-reduce:transition-none ${
                i === active ? 'z-10 opacity-100' : i === previous ? 'z-0 opacity-100' : 'z-0 opacity-0'
              }`}
            >
              <Image
                src={slide.image}
                alt=""
                fill
                priority={i === first}
                sizes="(max-width: 1152px) 100vw, 1152px"
                style={{ objectPosition: slide.focus }}
                className={`object-cover opacity-80 transition-transform duration-[9000ms] ease-out ${i === active && !still ? 'scale-[1.08]' : 'scale-100'}`}
              />
            </div>
          ),
        )}
      </div>
      {!still && slides.length > 1 && (
        <button
          type="button"
          onClick={() => setPaused((p) => !p)}
          aria-label={paused ? 'Play the season photos' : 'Pause the season photos'}
          className="group absolute right-1 top-1 z-20 grid h-11 w-11 cursor-pointer place-items-center rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#E8CF9C] sm:right-2 sm:top-2"
        >
          <span className="grid h-7 w-7 place-items-center rounded-full bg-[#22101A]/45 text-[#F3DEB0] ring-1 ring-[#E8CF9C]/40 backdrop-blur transition group-hover:bg-[#22101A]/70">
            {paused ? <Play className="h-3 w-3" aria-hidden /> : <Pause className="h-3 w-3" aria-hidden />}
          </span>
        </button>
      )}
    </>
  );
}
