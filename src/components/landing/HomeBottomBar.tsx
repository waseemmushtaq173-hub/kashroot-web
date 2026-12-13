'use client';

/**
 * The home page's bar at the foot of a phone screen: a floating, rounded bar
 * with the five places people go most (home, today's rates, selling, tracking
 * a load, signing in). From 640 px the header's own links do this job, so the
 * bar is hidden.
 *
 * While it is on screen it sets --kr-bottom-bar on <html>, which lifts the
 * floating microphone (FloatingVoice) above it instead of under it.
 */
import { useEffect } from 'react';
import Link from 'next/link';
import { House, PackagePlus, TrendingUp, Truck, UserRound } from 'lucide-react';

const ITEMS = [
  { href: '/', label: 'Home', Icon: House },
  { href: '/mandi-weather', label: 'Rates', Icon: TrendingUp },
  { href: '/compare-prices?tab=sell', label: 'Sell', Icon: PackagePlus },
  { href: '/tracking', label: 'Track', Icon: Truck },
  { href: '/login', label: 'Sign in', Icon: UserRound },
] as const;

/** The bar's height plus its gap from the screen's foot (h-16 + bottom-3). */
const LIFT = '5rem';

export function HomeBottomBar() {
  useEffect(() => {
    const phone = window.matchMedia('(max-width: 639.98px)');
    const root = document.documentElement;
    const apply = () => (phone.matches ? root.style.setProperty('--kr-bottom-bar', LIFT) : root.style.removeProperty('--kr-bottom-bar'));
    apply();
    phone.addEventListener('change', apply);
    return () => {
      phone.removeEventListener('change', apply);
      root.style.removeProperty('--kr-bottom-bar');
    };
  }, []);

  return (
    <nav
      aria-label="Quick links"
      data-bottom-bar
      style={{ bottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }}
      className="fixed inset-x-3 z-30 mx-auto max-w-md rounded-[1.4rem] bg-white/95 px-1.5 shadow-[0_16px_36px_-12px_rgba(60,10,30,0.45),inset_0_1px_0_#fff] ring-1 ring-[#C9A15B]/40 backdrop-blur-xl sm:hidden"
    >
      <ul className="grid h-16 grid-cols-5">
        {ITEMS.map(({ href, label, Icon }) => {
          const here = href === '/';
          return (
            <li key={href} className="flex">
              <Link
                href={href}
                aria-current={here ? 'page' : undefined}
                className={`flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 rounded-2xl text-[11px] font-semibold no-underline hover:no-underline ${here ? 'text-[#7A1838]' : 'text-slate-600 hover:text-[#22101A]'}`}
              >
                <span className={`grid h-8 w-11 place-items-center rounded-full ${here ? 'bg-gradient-to-b from-[#F6E4BC] to-[#E8CF9C]' : ''}`}>
                  <Icon className="h-[19px] w-[19px]" strokeWidth={here ? 2.4 : 2} aria-hidden />
                </span>
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
