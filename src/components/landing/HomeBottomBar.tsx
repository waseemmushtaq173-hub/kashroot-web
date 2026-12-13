'use client';

/**
 * The home page's bar at the foot of a phone screen: a floating, rounded bar
 * with Home, every portal, the voice assistant (the raised button in the
 * middle), help and sign-in. On a phone these live here only: the top bar
 * shows the logo alone (SiteHeader phoneBar) and the search box has no
 * microphone of its own, so nothing is in two places. From 640 px the bar is
 * hidden and the top bar and the search box carry them again.
 *
 * The page keeps room under its footer for the bar (page.tsx), so the bar
 * never covers the last line, and there is no floating microphone on the home
 * page (FloatingVoice), so the bar is the only thing over the page.
 */
import Link from 'next/link';
import { House, LayoutGrid, LifeBuoy, Mic, UserRound, type LucideIcon } from 'lucide-react';

import { loginHref, PORTALS } from '@/lib/auth/roles';
import { useMyPortal, useRecentPortal } from '@/lib/auth/session';

const ITEM = 'flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 rounded-2xl text-[11px] font-semibold no-underline hover:no-underline';

function Item({ href, label, Icon, here = false, signIn = false }: { href: string; label: string; Icon: LucideIcon; here?: boolean; signIn?: boolean }) {
  return (
    <li className="flex">
      <Link href={href} aria-current={here ? 'page' : undefined} data-signin-link={signIn ? '' : undefined} className={`${ITEM} ${here ? 'text-[#7A1838]' : 'text-slate-600 hover:text-[#22101A]'}`}>
        <span className={`grid h-8 w-11 place-items-center rounded-full ${here ? 'bg-gradient-to-b from-[#F6E4BC] to-[#E8CF9C]' : ''}`}>
          <Icon className="h-[19px] w-[19px]" strokeWidth={here ? 2.4 : 2} aria-hidden />
        </span>
        {label}
      </Link>
    </li>
  );
}

export function HomeBottomBar() {
  // The same sign-in link as the top bar: your portal when signed in, else the portal last used here, else sign-in.
  const myPortal = useMyPortal();
  const recentPortal = useRecentPortal();
  const shown = myPortal ?? recentPortal;
  const account = shown ? (myPortal ? PORTALS[shown].home : loginHref(shown, PORTALS[shown].home)) : '/login';

  return (
    <nav
      aria-label="Quick links"
      data-bottom-bar
      style={{ bottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }}
      className="fixed inset-x-3 z-30 mx-auto max-w-md rounded-[1.4rem] bg-white/95 px-1.5 shadow-[0_16px_36px_-12px_rgba(60,10,30,0.45),inset_0_1px_0_#fff] ring-1 ring-[#C9A15B]/40 backdrop-blur-xl sm:hidden"
    >
      <ul className="grid h-16 grid-cols-5">
        <Item href="/" label="Home" Icon={House} here />
        <Item href="#portals-heading" label="Portals" Icon={LayoutGrid} />
        <li className="flex justify-center">
          {/* The voice assistant: a raised gold button in the middle of the bar (FloatingVoice opens on kr:voice-open). */}
          <button
            type="button"
            onClick={() => window.dispatchEvent(new Event('kr:voice-open'))}
            aria-label="Ask by voice"
            className="-mt-5 grid h-14 w-14 cursor-pointer place-items-center self-start rounded-full bg-gradient-to-b from-[#9E2A4E] to-[#4A0E24] text-[#F6E4BC] shadow-[0_10px_20px_-6px_rgba(74,14,36,0.7),inset_0_1px_0_rgba(255,255,255,0.25)] ring-4 ring-white"
          >
            <Mic className="h-6 w-6" aria-hidden />
          </button>
        </li>
        <li className="flex">
          {/* The same Help & support drawer as the top bar's (which hides on a phone): the header's HelpButton opens on kr:help-open. */}
          <button type="button" onClick={() => window.dispatchEvent(new Event('kr:help-open'))} aria-label="Help & support" data-help-button className={`${ITEM} cursor-pointer text-slate-600 hover:text-[#22101A]`}>
            <span className="grid h-8 w-11 place-items-center rounded-full">
              <LifeBuoy className="h-[19px] w-[19px]" strokeWidth={2} aria-hidden />
            </span>
            Help
          </button>
        </li>
        <Item href={account} label={shown ? 'My portal' : 'Sign in'} Icon={UserRound} signIn />
      </ul>
    </nav>
  );
}
