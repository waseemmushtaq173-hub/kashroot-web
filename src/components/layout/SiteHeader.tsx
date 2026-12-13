'use client';

import Link from 'next/link';
import { useState, useRef, useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { ArrowLeft, LayoutGrid, ChevronDown, Home, LogIn, LogOut, MapPinned, Menu, Leaf, Pill, Scale, ShoppingBag, Snowflake, Sprout, Tractor, UserPlus, UserRound, X } from 'lucide-react';
import { BrandMark } from '@/components/brand/Shikara';
import { MyDetailsPanel } from '@/components/portal/MyDetailsPanel';
import { MY_DETAILS } from '@/components/portal/myDetailsConfig';
import { FloatingVoice } from '@/components/voice/FloatingVoice';
import { loginHref, PORTALS, PUBLIC_PORTAL_IDS, type PortalId } from '@/lib/auth/roles';
import { useBusinessMember } from '@/lib/auth/businessMember';
import { PORTAL_CARD_FOR } from '@/lib/portalCardsConfig';
import { useSecretAdminTap, useShowAdmin } from '@/lib/client/adminDevice';
import { signOutOfPortal, useMyPortal, useRecentPortal, useSignedIn } from '@/lib/auth/session';
import { HelpButton } from '@/components/layout/HelpButton';
import { SocialIcons } from '@/components/layout/SocialIcons';

/**
 * `dark` (default) is the original look for the dark dashboards. `light` is for
 * the bright pages — landing and the three tools — and swaps every colour to
 * explicit slate/white classes, because the kr-* text and surface variables the
 * dark look relies on are only defined inside .kr-light.
 */
export type SiteTone = 'dark' | 'light';

/**
 * The menu, in two groups: the portals (each with its own sign-in) and the
 * tools anyone can use without signing in. Every page of the site is
 * reachable from here, once.
 */
interface MenuItem {
  title: string;
  href: string;
  desc: string;
  /** Set for portal rows: draws the portal's own 3D colour badge. */
  portal?: PortalId;
}
export const TOOL_ITEMS: MenuItem[] = [
  { title: 'Price Comparison', href: '/compare-prices', desc: 'Compare offers and order, or list what you sell' },
  { title: 'Live mandi rates & weather', href: '/mandi-weather', desc: 'Today’s prices and the forecast' },
  { title: 'KashRoot TrueScan — is it genuine?', href: '/supplies/tester', desc: 'Check a fertiliser or pesticide against the Government lists' },
];
const PORTAL_ITEMS: MenuItem[] = PUBLIC_PORTAL_IDS.map((id) => ({
  title: PORTALS[id].label,
  href: PORTALS[id].home,
  // The menu says the portal's real purpose — the same copy the homepage
  // cards use (lib/portalCardsConfig), never a "3D" promotional line.
  desc: PORTAL_CARD_FOR[id]?.purpose ?? PORTALS[id].tagline,
  portal: id,
}));

/** Each portal's own icon, for its 3D badge in the menus. */
const PORTAL_ICONS: Record<PortalId, typeof Sprout> = {
  farmer: Sprout,
  buyer: ShoppingBag,
  kissan: Tractor,
  rental: Snowflake,
  tracking: MapPinned,
  dealer: Pill,
  expert: Leaf,
  trader: Scale,
  admin: UserRound,
  hub: UserRound,
  business: UserRound,
};

/** The menu groups, with Admin (last) only on an admin's own device. */
function useMenuSections(): { heading: string; items: MenuItem[] }[] {
  const showAdmin = useShowAdmin();
  return [
    { heading: 'Portals', items: PORTAL_ITEMS },
    { heading: 'Tools — no sign-in needed', items: TOOL_ITEMS },
    ...(showAdmin ? [{ heading: 'Staff', items: [{ title: 'Admin', href: PORTALS.admin.home, desc: PORTALS.admin.tagline }] }] : []),
  ];
}

/**
 * Back, on every page but the home page: the tool pages (Price Comparison,
 * mandi rates, fertiliser check) and the rest had no way back in the phone
 * app. Goes to the previous page, or home when the page was opened directly.
 */
function BackButton({ light }: { light: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  if (pathname === '/') return null;
  const back = () => {
    // A page opened from a link elsewhere (or a fresh app start) has nothing of ours to go back to.
    const fromHere = typeof document !== 'undefined' && document.referrer.startsWith(window.location.origin);
    if (fromHere && window.history.length > 1) router.back();
    else router.push('/');
  };
  return (
    <button
      type="button"
      onClick={back}
      aria-label="Back"
      className={`inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-1 rounded-xl px-2.5 text-sm font-semibold transition ${light ? 'text-slate-800 ring-1 ring-slate-900/10 hover:bg-white' : 'text-kr-text-primary ring-1 ring-white/30 hover:bg-white/20'}`}
    >
      <ArrowLeft className="h-5 w-5" aria-hidden />
      <span className="hidden sm:inline">Back</span>
    </button>
  );
}

/**
 * Phone menu: one button opens everything the desktop bar shows — sign in,
 * create account, the public pages and every portal — so nothing on the site
 * needs "Desktop site" to be reached.
 */
function MobileMenu({ showAuth }: { showAuth: boolean }) {
  const sections = useMenuSections();
  const myPortal = useMyPortal();
  const recentPortal = useRecentPortal();
  const portal = myPortal ?? recentPortal;
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', onOutside);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('pointerdown', onOutside);
      document.removeEventListener('keydown', onEsc);
    };
  }, [open]);

  const close = () => setOpen(false);
  const item = 'block rounded-xl px-3 py-2.5 text-sm font-semibold text-slate-900 no-underline transition-colors hover:bg-slate-900/5 hover:no-underline';
  const heading = 'px-3 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-500';

  return (
    <div className="md:hidden" ref={wrapRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls="mobile-menu"
        className="flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-slate-900/10 bg-white/85 px-2.5 py-2 text-sm font-semibold text-slate-800 backdrop-blur-md transition hover:bg-white min-[440px]:px-3"
      >
        {open ? <X className="h-4 w-4" aria-hidden /> : <Menu className="h-4 w-4" aria-hidden />}
        {/* Narrow phones: the icon alone (Help and Sign in sit beside it); its name stays "Menu". */}
        <span className="sr-only min-[440px]:not-sr-only">Menu</span>
      </button>

      {open && (
        <div
          id="mobile-menu"
          className="absolute inset-x-0 top-full z-50 max-h-[calc(100svh-4.5rem)] overflow-y-auto border-b border-slate-900/10 bg-white px-3 pb-4 pt-2 shadow-[0_24px_60px_-20px_rgba(15,23,42,0.35)]"
        >
          {showAuth && portal && (
            <div className="p-1">
              <Link href={myPortal ? PORTALS[portal].home : loginHref(portal, PORTALS[portal].home)} onClick={close} className="flex items-center justify-center gap-2 rounded-xl bg-chinar px-3 py-3 text-sm font-semibold text-white no-underline shadow-sm hover:bg-chinar-hover hover:no-underline">
                <UserRound className="h-4 w-4" aria-hidden /> {myPortal ? `Open my ${PORTALS[portal].label} portal` : `${PORTALS[portal].label} portal sign-in`}
              </Link>
            </div>
          )}
          {showAuth && !myPortal && (
            <div className="grid grid-cols-2 gap-2 p-1">
              <Link href="/login" onClick={close} className="flex items-center justify-center gap-2 rounded-xl bg-chinar px-3 py-3 text-sm font-semibold text-white no-underline shadow-sm hover:bg-chinar-hover hover:no-underline">
                <LogIn className="h-4 w-4" aria-hidden /> Sign in
              </Link>
              <Link href="/register" onClick={close} className="flex items-center justify-center gap-2 rounded-xl bg-white px-3 py-3 text-sm font-semibold text-slate-900 no-underline ring-1 ring-slate-900/15 hover:bg-slate-50 hover:no-underline">
                <UserPlus className="h-4 w-4" aria-hidden /> Create account
              </Link>
            </div>
          )}
          {sections.map((sec) => (
            <div key={sec.heading}>
              <p className={heading}>{sec.heading}</p>
              {sec.items.map((p) => (
                <Link key={p.href} href={p.href} onClick={close} className={item}>
                  <span className="flex items-start gap-2.5">
                    {p.portal && (
                      <span aria-hidden className={`mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br ${PORTALS[p.portal].theme.badge} text-white shadow-md ring-1 ${PORTALS[p.portal].theme.ring} [transform:perspective(400px)_rotateX(8deg)]`}>
                        {(() => { const Icon = PORTAL_ICONS[p.portal]; return <Icon className="h-[18px] w-[18px]" aria-hidden />; })()}
                      </span>
                    )}
                    <span className="min-w-0">
                      {p.title}
                      <span className="block text-xs font-normal text-slate-500">{p.desc}</span>
                    </span>
                  </span>
                </Link>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function PortalMenu({ onOpenPortals, tone }: { onOpenPortals?: () => void; tone: SiteTone }) {
  const light = tone === 'light';
  const sections = useMenuSections();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onEsc);
    };
  }, [open]);

  return (
    <div className="relative" ref={wrapRef}>
      <button
        onClick={() => (onOpenPortals ? onOpenPortals() : setOpen((v) => !v))}
        aria-expanded={open}
        aria-haspopup="menu"
        className={
          light
            ? 'flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-900/10 bg-white/80 px-3 py-2 text-label font-semibold text-slate-800 backdrop-blur-md transition-all hover:bg-white'
            : 'flex min-h-11 items-center gap-1.5 rounded-lg border border-white/30 bg-white/15 px-3 py-2 text-label font-semibold text-kr-text-primary backdrop-blur-md transition-all hover:border-[#D4AF37] hover:bg-white/25'
        }
      >
        <LayoutGrid className="w-4 h-4" />
        Portals
        <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          role="menu"
          className={`absolute right-0 top-full mt-2 grid w-[22rem] max-w-[calc(100vw-2rem)] max-h-[80vh] overflow-y-auto rounded-2xl border p-2 backdrop-blur-xl lg:w-[42rem] lg:grid-cols-2 lg:gap-x-2 ${
            light
              ? 'border-slate-900/10 bg-white/90 shadow-[0_24px_60px_-20px_rgba(15,23,42,0.35)]'
              : 'border-white/25 bg-white/15 shadow-[0_24px_60px_-20px_rgba(7,11,26,0.6)]'
          }`}
        >
          {sections.map((sec, i) => (
            <div key={sec.heading} role="group" aria-label={sec.heading} className={`${i === 0 ? 'lg:row-span-2' : i === 1 ? 'mt-1 border-t pt-1 lg:mt-0 lg:border-l lg:border-t-0 lg:pl-2 lg:pt-0' : 'mt-1 border-t pt-1 lg:col-start-2 lg:border-l lg:pl-2'} ${light ? 'border-slate-900/10' : 'border-white/20'}`}>
              <p className={`px-3 pb-1 pt-2 text-[11px] font-bold uppercase tracking-[0.14em] ${light ? 'text-slate-500' : 'text-kr-text-secondary'}`}>{sec.heading}</p>
              {sec.items.map((p) => {
                const theme = p.portal ? PORTALS[p.portal].theme : null;
                const Icon = p.portal ? PORTAL_ICONS[p.portal] : null;
                return (
                  <Link
                    key={p.href}
                    href={p.href}
                    role="menuitem"
                    onClick={() => setOpen(false)}
                    className={`flex items-start gap-3 rounded-xl px-3 py-2.5 no-underline transition-colors hover:no-underline ${theme ? theme.wash : light ? 'hover:bg-slate-900/5' : 'hover:bg-white/30'}`}
                  >
                    {theme && Icon && (
                      <span aria-hidden className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br ${theme.badge} text-white shadow-[0_6px_14px_rgba(15,23,42,0.25),inset_0_1px_0_rgba(255,255,255,0.35)] ring-1 ${theme.ring} transition-transform duration-200 [transform:perspective(500px)_rotateX(10deg)] hover:[transform:perspective(500px)_rotateX(0deg)_translateY(-2px)]`}>
                        <Icon className="h-5 w-5" />
                      </span>
                    )}
                    <span className="min-w-0">
                      <span className={`block text-sm font-semibold ${theme ? theme.text : light ? 'text-slate-900' : 'text-kr-text-primary'}`}>{p.title}</span>
                      <span className={`block text-xs ${light ? 'text-slate-600' : 'text-kr-text-secondary'}`}>{p.desc}</span>
                    </span>
                  </Link>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function SiteHeader({
  hideSignIn = false,
  onOpenPortals,
  tone = 'dark',
  showRoleSignIn = false,
  phoneBar = false,
  portal,
}: {
  hideSignIn?: boolean;
  onOpenPortals?: () => void;
  tone?: SiteTone;
  /** Light tone only: show a "Sign in" link in the bar. */
  showRoleSignIn?: boolean;
  /**
   * The page has its own bar at the foot of a phone (the home page's HomeBottomBar) with Help, Sign in and the portals:
   * on a phone this top bar then shows the logo alone, so nothing is in two places. Wider screens keep everything here.
   */
  phoneBar?: boolean;
  /** Inside a portal: show only that portal, Home and Sign out — no portal picker. */
  portal?: PortalId | null;
}) {
  const light = tone === 'light';
  const secretTap = useSecretAdminTap();
  // The button shows the signed-in portal, else the portal last visited on
  // this device — always labelled and routed honestly.
  const myPortal = useMyPortal();
  const recentPortal = useRecentPortal();
  const shownPortal = myPortal ?? recentPortal;

  if (portal) {
    return <PortalHeader portal={portal} />;
  }

  const navLink = light
    ? 'min-h-11 items-center rounded-lg px-2.5 py-2 text-label font-medium sm:px-3 text-slate-700 no-underline transition-colors hover:bg-white hover:text-slate-900 hover:no-underline'
    : 'rounded-lg px-3 py-2 text-label text-kr-text-secondary transition-colors hover:bg-white/40 hover:text-kr-text-primary';

  return (
    <header
      className={
        light
          ? 'sticky top-0 z-40 bg-[#FBF7F0]/90 backdrop-blur-xl shadow-[0_10px_30px_-18px_rgba(60,10,30,0.35)]'
          : 'sticky top-0 z-40 border-b border-white/25 bg-kr-bg-surface/75 backdrop-blur-xl supports-[backdrop-filter]:bg-kr-bg-surface/65 shadow-[0_8px_30px_-12px_rgba(7,11,26,0.35)]'
      }
    >
      {light && <span aria-hidden className="kr-spectrum pointer-events-none absolute inset-x-0 bottom-0 h-px" />}
      <nav
        className={
          light
            ? 'mx-auto flex max-w-7xl items-center justify-between gap-2 px-4 py-3 sm:gap-4 sm:px-6 lg:px-8'
            : 'kr-container flex items-center justify-between gap-4 py-3'
        }
        aria-label="Primary"
      >
        <div className="flex shrink-0 items-center gap-1.5">
          <BackButton light={light} />
          <Link href="/" onClick={secretTap} className={`inline-flex min-h-11 shrink-0 items-center ${light ? 'text-slate-900 no-underline hover:no-underline' : ''}`}>
            <BrandMark fitPhone={light} />
          </Link>
        </div>

        {/* Produce, supplies and Price Comparison live in their portals and the Portals menu, not here. */}
        <div className="flex items-center gap-1.5 sm:gap-2">
          <HelpButton className={phoneBar ? 'max-sm:hidden' : ''} listen={phoneBar} />
          {light && showRoleSignIn && !hideSignIn && (
            // Next to Help & support on every screen; on a phone "My portal" keeps it short.
            <Link
              href={shownPortal ? (myPortal ? PORTALS[shownPortal].home : loginHref(shownPortal, PORTALS[shownPortal].home)) : '/login'}
              className={`${navLink} inline-flex whitespace-nowrap ${phoneBar ? 'max-sm:hidden' : ''}`}
              data-signin-link
            >
              {shownPortal ? (
                <>
                  <span className="md:hidden">My portal</span>
                  <span className="hidden md:inline">My {PORTALS[shownPortal].label} portal</span>
                </>
              ) : (
                'Sign in'
              )}
            </Link>
          )}
          <div className="hidden md:block">
            <PortalMenu onOpenPortals={onOpenPortals} tone={tone} />
          </div>
          <div className={phoneBar ? 'max-sm:hidden' : 'contents'}>
            <MobileMenu showAuth={!hideSignIn} />
          </div>
        </div>
      </nav>
      <FloatingVoice />
    </header>
  );
}

/**
 * Site footer, the same everywhere: the brand, the company line (© 2026
 * KashRoot Pvt Ltd) and KashRoot's social
 * pages only. Help & support is in every top bar; the portals (buying, selling,
 * supplies) are in the Portals menu, and their old addresses send people to
 * the right portal tab. (`portal` is still accepted from older callers.)
 */
export function SiteFooter({ tone = 'dark' }: { tone?: SiteTone; portal?: PortalId | null }) {
  const light = tone === 'light';
  const businessMember = useBusinessMember();

  return (
    <footer
      className={
        light
          ? 'border-t border-slate-900/5 bg-white/85 backdrop-blur-xl'
          : 'border-t border-white/25 bg-kr-bg-surface/70 backdrop-blur-xl supports-[backdrop-filter]:bg-kr-bg-surface/60'
      }
    >
      <div
        className={`flex flex-col items-start justify-between gap-4 py-8 sm:flex-row sm:items-center ${
          light ? 'mx-auto max-w-7xl px-4 sm:px-6 lg:px-8' : 'kr-container'
        }`}
      >
        <div className={light ? 'text-slate-900' : ''}>
          <BrandMark size="sm" />
          <p className={`mt-2 text-caption ${light ? 'text-slate-600' : 'text-kr-text-secondary'}`}>
            &copy; 2026 KashRoot Pvt Ltd
          </p>
          {/* The way into the Business admin is shown only to a person who is part of a business: customers never see it. */}
          {businessMember === true && (
            <Link href="/business/dashboard" className={`-ml-1 inline-flex min-h-11 items-center px-1 text-caption underline underline-offset-4 ${light ? 'text-slate-600 hover:text-slate-900' : 'text-kr-text-secondary hover:text-kr-text-primary'}`}>
              Business admin
            </Link>
          )}
        </div>
        {/* Only the social pages: help is in every top bar (Help & support), the portals in the Portals menu.
            Room on the right, so the floating voice button never covers the last link. */}
        <div className="pr-20">
          <SocialIcons />
        </div>
      </div>
    </footer>
  );
}

/**
 * Inside a portal: brand, the portal's name, My details, Home and Sign out —
 * no portal picker and no common tools (mandi rates, Price Comparison,
 * fertiliser check: those are on the home page). A portal open to guests
 * (Tracking) offers Sign in instead. Sign out leaves this portal only; other
 * portals signed in here stay so.
 */
function PortalHeader({ portal }: { portal: PortalId }) {
  const router = useRouter();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const signedIn = useSignedIn(portal);
  const hasDetailsForm = Boolean(MY_DETAILS[portal]) && signedIn !== false;
  const signOut = async () => {
    await signOutOfPortal(portal);
    router.replace(loginHref(portal));
  };
  return (
    <header className="sticky top-0 z-40 bg-[#FBF7F0]/90 shadow-[0_10px_30px_-18px_rgba(60,10,30,0.35)] backdrop-blur-xl">
      <span aria-hidden className="kr-spectrum pointer-events-none absolute inset-x-0 bottom-0 h-px" />
      <nav aria-label="Portal" className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-8">
        <div className="flex min-w-0 items-center gap-3">
          <Link href="/" aria-label="KashRoot home" className="shrink-0 text-slate-900 no-underline hover:no-underline">
            <BrandMark compactOnPhone />
          </Link>
          <span className="hidden truncate rounded-full bg-slate-900/5 px-3 py-1 text-xs font-semibold text-slate-700 sm:inline">
            {PORTALS[portal].label} portal
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          {hasDetailsForm && (
            <button type="button" onClick={() => setDetailsOpen(true)} className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-2 text-sm font-semibold text-slate-800 transition hover:bg-white sm:px-3">
              <UserRound className="h-4 w-4" aria-hidden /> <span>My details</span>
            </button>
          )}
          <HelpButton />
          <Link href="/" className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-2 text-sm font-medium text-slate-700 no-underline transition hover:bg-white hover:text-slate-900 hover:no-underline">
            <Home className="h-4 w-4" aria-hidden /> Home
          </Link>
          {signedIn === false ? (
            <Link href={loginHref(portal, PORTALS[portal].home)} className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-900/10 bg-white/80 px-3 py-2 text-sm font-semibold text-slate-800 no-underline transition hover:bg-white hover:no-underline">
              <LogIn className="h-4 w-4" aria-hidden /> Sign in
            </Link>
          ) : (
            <button type="button" onClick={signOut} className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-900/10 bg-white/80 px-3 py-2 text-sm font-semibold text-slate-800 transition hover:bg-white">
              <LogOut className="h-4 w-4" aria-hidden /> Sign out
            </button>
          )}
        </div>
      </nav>
      {detailsOpen && <MyDetailsPanel portal={portal} open onClose={() => setDetailsOpen(false)} />}
    </header>
  );
}
