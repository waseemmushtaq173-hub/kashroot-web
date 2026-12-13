/**
 * Landing page, phone-first, laid out like a shopping app's home:
 *
 *   1. a season ticket — this season's photograph inside a trade-ticket shape
 *      (perforated edge, punched notches) with what KashRoot does;
 *   2. one search box (finds goods on Price Comparison), with a camera that
 *      opens TrueScan's label check and a microphone that jumps to the voice
 *      assistant;
 *   3. six drawn tiles (TileArt) for the six things people come to do, and
 *      "All portals" under them;
 *   4. a live strip with real counts from the database (shown only when a
 *      count is there — no invented numbers, ever);
 *   5. a dark card on paying only after delivery;
 *   6. below: the voice assistant, TrueScan and every portal;
 *   7. on a phone, a floating bar of quick links at the foot (HomeBottomBar).
 *
 * KashRoot is a trade platform for many goods, not only crops, so the pictures
 * are of trade (rates, a balance, a bag, a shield, a bottle under a lens, a
 * truck), not of one fruit.
 *
 * A server component; the interactive sections are client islands.
 */
import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { ArrowRight, Camera, LayoutGrid, Mic, Search } from 'lucide-react';

import { FertilizerChecker } from '@/components/fertilizer/FertilizerChecker';
import { HomeBottomBar } from '@/components/landing/HomeBottomBar';
import { PortalGrid } from '@/components/landing/PortalGrid';
import { CompareArt, EscrowArt, RatesArt, SellArt, TrackArt, TrueScanArt } from '@/components/landing/TileArt';
import { VoiceConcierge } from '@/components/voice/VoiceConcierge';
import { SiteFooter, SiteHeader } from '@/components/layout/SiteHeader';
import { supabase } from '@/lib/supabase';
import { SEASON_SLIDES, seasonForDate, type SeasonId } from '@/lib/seasons';
import { SITE_URL, SOCIAL_LINKS } from '@/lib/site';


// Only the home page is canonical to "/"; other pages keep their own address.
export const metadata: Metadata = { alternates: { canonical: '/' } };

/** Tells search engines the site's name and logo, so a search for "KashRoot" shows it by name. */
const BRAND_JSON_LD = JSON.stringify([
  { '@context': 'https://schema.org', '@type': 'WebSite', name: 'KashRoot', alternateName: ['Kash Root', 'Kashroot', 'kashroot', 'KashRoot India'], url: `${SITE_URL}/` },
  { '@context': 'https://schema.org', '@type': 'Organization', name: 'KashRoot', alternateName: 'Kashroot', url: `${SITE_URL}/`, logo: `${SITE_URL}/icons/icon-512.png`, description: 'KashRoot: pay-after-delivery trade, live mandi rates and price comparison for growers, traders and buyers.', sameAs: SOCIAL_LINKS.map((l) => l.href) },
]);

// Re-render hourly so the hero opens on the current season, not the build's.
export const revalidate = 3600;

/** The season ticket's words: the season, and what trading looks like in it. */
const SEASON_TICKET: Record<SeasonId, { name: string; line: string }> = {
  spring: { name: 'Spring market', line: 'Seeds, sprays and supplies, priced side by side.' },
  summer: { name: 'Summer market', line: 'Fresh goods moving fast: know today’s rate first.' },
  autumn: { name: 'Harvest market', line: 'The busiest season: sell, store and ship with trust.' },
  winter: { name: 'Winter market', line: 'Stored stock, steady trade: compare before you deal.' },
};

/** Champagne-gold foil: the premium accent on buttons, badges and step numbers (dark wine text on it clears 7:1). */
const GOLD = 'bg-gradient-to-b from-[#F6E4BC] via-[#E2C07E] to-[#C9A15B] text-[#2A0F1C] shadow-[inset_0_1px_0_rgba(255,255,255,0.6),inset_0_-1px_0_rgba(120,80,20,0.35)]';

/** The six tiles, in the order people reach for them. `badge` is said only where it is true. */
const TILES = [
  { href: '/mandi-weather', name: 'Mandi Rates', Art: RatesArt, badge: { text: 'Live', dot: true } },
  { href: '/compare-prices', name: 'Compare Prices', Art: CompareArt },
  { href: '/escrow', name: 'Pay After Delivery', Art: EscrowArt },
  { href: '/compare-prices?tab=sell', name: 'Sell Your Goods', Art: SellArt },
  { href: '/supplies/tester', name: 'TrueScan Check', Art: TrueScanArt, badge: { text: 'Free', dot: false } },
  { href: '/tracking', name: 'Track a Load', Art: TrackArt },
] as const;

/**
 * Real live platform counts for the hero, straight from the database (the
 * public, signed-out tables). Each count stands on its own: when one cannot
 * be read it is simply not shown — no invented numbers, ever.
 */
async function liveMetrics(): Promise<{ stores: number | null; lots: number | null; rates: number | null }> {
  const count = async (table: string, match: Record<string, string | boolean>): Promise<number | null> => {
    try {
      // Count on id, not *: the anon SELECT grant is column-scoped, so
      // select=* is denied (401) while an exact count on id is allowed.
      const { count, error } = await supabase.from(table).select('id', { count: 'exact', head: true }).match(match);
      if (error) console.error('[liveMetrics]', table, JSON.stringify(error));
      return error ? null : count ?? null;
    } catch (e) {
      console.error('[liveMetrics]', table, 'threw:', e instanceof Error ? e.message : String(e));
      return null;
    }
  };
  // Today in India (the database dates a rate in IST), as outboxSend does.
  const indiaDay = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const [stores, lots, rates] = await Promise.all([
    count('rental_listings', { kind: 'cold_store', active: true }),
    count('market_listings', { active: true }),
    count('mandi_rates', { rate_date: indiaDay }),
  ]);
  return { stores, lots, rates };
}

export default async function HomePage() {
  const metrics = await liveMetrics();
  const fmt = (n: number) => n.toLocaleString('en-IN');
  const season = seasonForDate(new Date());
  const ticket = SEASON_TICKET[season];
  const photo = SEASON_SLIDES.find((s) => s.season === season) ?? SEASON_SLIDES[0];
  const live = [
    metrics.rates != null && metrics.rates > 0 ? `${fmt(metrics.rates)} mandi ${metrics.rates === 1 ? 'rate' : 'rates'} posted today` : null,
    metrics.lots != null && metrics.lots > 0 ? `${fmt(metrics.lots)} ${metrics.lots === 1 ? 'lot' : 'lots'} on sale` : null,
    metrics.stores != null && metrics.stores > 0 ? `${fmt(metrics.stores)} cold ${metrics.stores === 1 ? 'store' : 'stores'}` : null,
  ].filter((t): t is string => t !== null);
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: BRAND_JSON_LD }} />
      {/* Premium ground: warm ivory with a faint champagne and wine glow at the top, under the header, the ticket and the tiles. */}
      <div className="relative isolate bg-[#FBF7F0]">
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[48rem] bg-[radial-gradient(56rem_24rem_at_10%_0%,rgba(201,161,91,0.22)_0%,transparent_60%),radial-gradient(48rem_22rem_at_100%_12%,rgba(122,24,56,0.10)_0%,transparent_60%),linear-gradient(#F6EEE2,#FBF7F0)]" />
        <SiteHeader tone="light" showRoleSignIn />

        <main id="main-content" className="mx-auto max-w-6xl px-4 pb-8 pt-3 sm:px-6 sm:pt-5 lg:px-8">
          {/* 1. The season ticket: a photograph in a trade ticket, notched at the perforation. */}
          <section aria-labelledby="home-title" className="relative">
            <div className="relative overflow-hidden rounded-[1.75rem] bg-[#22101A] shadow-[0_1px_0_rgba(255,255,255,0.08)_inset,0_30px_60px_-28px_rgba(60,10,30,0.75),0_10px_20px_-12px_rgba(60,10,30,0.45)] ring-1 ring-[#C9A15B]/45">
              <Image src={photo.image} alt="" fill priority sizes="(max-width: 1152px) 100vw, 1152px" className="object-cover opacity-80" style={{ objectPosition: photo.focus }} />
              <div aria-hidden className="absolute inset-0 bg-gradient-to-r from-[#22101A]/95 via-[#22101A]/75 to-[#22101A]/15" />
              <div className="relative grid gap-4 p-5 sm:grid-cols-[1fr_auto] sm:items-end sm:p-8">
                <div className="max-w-xl">
                  <p className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.3em] text-[#E8CF9C]">
                    <span aria-hidden className="h-px w-6 bg-gradient-to-r from-transparent to-[#E8CF9C]" />
                    {ticket.name}
                  </p>
                  <h1 id="home-title" className="font-display mt-3 text-[1.75rem] leading-[1.1] font-semibold tracking-tight text-white [text-wrap:balance] sm:text-5xl">
                    Trade anything. <span className="bg-gradient-to-r from-[#F3DEB0] via-[#E2C07E] to-[#C9A15B] bg-clip-text italic text-transparent">Pay when it arrives.</span>
                  </h1>
                  <p className="mt-2.5 max-w-md text-sm leading-relaxed text-white/80 sm:text-base">{ticket.line}</p>
                </div>
                <Link href="/compare-prices" className={`inline-flex min-h-11 w-fit items-center gap-1.5 rounded-full px-5 text-sm font-semibold tracking-wide no-underline transition hover:brightness-105 hover:no-underline ${GOLD}`}>
                  Start trading <ArrowRight className="h-4 w-4" aria-hidden />
                </Link>
              </div>
              {/* The ticket's tear line: a dashed edge and two punched notches. */}
              <div aria-hidden className="relative h-0 border-t border-dashed border-[#C9A15B]/50" />
              <div aria-hidden className="relative flex items-center justify-between px-5 py-2.5 text-[10px] font-semibold uppercase tracking-[0.3em] text-[#E8CF9C]/80 sm:px-8">
                <span>KashRoot</span>
                <span>Valid all season</span>
              </div>
            </div>
            <span aria-hidden className="absolute -left-2.5 bottom-[2.1rem] h-5 w-5 rounded-full bg-[#F7F0E5]" />
            <span aria-hidden className="absolute -right-2.5 bottom-[2.1rem] h-5 w-5 rounded-full bg-[#F7F0E5]" />
          </section>

          {/* 2. One search box: finds goods on Price Comparison. The camera checks a label; the microphone asks out loud. */}
          <form role="search" action="/compare-prices" method="get" className="mt-4 flex h-14 items-center gap-1 rounded-2xl bg-white pl-4 pr-1.5 shadow-[0_1px_0_#fff_inset,0_14px_30px_-18px_rgba(60,10,30,0.45)] ring-1 ring-[#C9A15B]/35 focus-within:ring-2 focus-within:ring-[#B08440] sm:mt-5 sm:h-16">
            <Search className="h-5 w-5 shrink-0 text-[#7A1838]" aria-hidden />
            <label htmlFor="home-search" className="sr-only">Search goods and compare prices</label>
            <input id="home-search" name="q" type="search" enterKeyHint="search" placeholder="Search any goods" className="h-full min-w-0 flex-1 border-0 bg-transparent px-2 text-base text-[#22101A] shadow-none outline-none placeholder:text-slate-500 focus:border-0 focus:shadow-none focus:outline-none focus:ring-0" />
            <span aria-hidden className="h-7 w-px bg-[#C9A15B]/35" />
            <Link href="/supplies/tester" aria-label="Check a product label with TrueScan" title="Check a label" className="grid h-11 w-11 place-items-center rounded-xl text-[#7A1838] hover:bg-[#F6EEE2]">
              <Camera className="h-5 w-5" aria-hidden />
            </Link>
            <Link href="#voice-assistant" aria-label="Ask by voice" title="Ask by voice" className="grid h-11 w-11 place-items-center rounded-xl text-[#7A1838] hover:bg-[#F6EEE2]">
              <Mic className="h-5 w-5" aria-hidden />
            </Link>
          </form>

          {/* 3. Six drawn tiles: three across on a phone, six across on a wide screen. */}
          <ul aria-label="KashRoot tools" className="mt-5 grid grid-cols-3 gap-2.5 sm:gap-4 lg:grid-cols-6">
            {TILES.map((t) => (
              <li key={t.href} className="min-w-0">
                <Link
                  href={t.href}
                  className="group relative flex h-full min-h-[7.5rem] flex-col items-center justify-start gap-1.5 rounded-[1.35rem] bg-gradient-to-b from-white to-[#FCF8F1] px-1.5 pb-3 pt-4 text-center text-[#22101A] no-underline shadow-[0_1px_0_#fff_inset,0_2px_4px_-2px_rgba(60,10,30,0.12),0_14px_28px_-18px_rgba(60,10,30,0.4)] ring-1 ring-[#C9A15B]/25 transition duration-300 hover:-translate-y-0.5 hover:no-underline hover:ring-[#C9A15B]/60 hover:shadow-[0_1px_0_#fff_inset,0_22px_36px_-18px_rgba(60,10,30,0.5)] motion-reduce:transition-none motion-reduce:hover:translate-y-0 sm:min-h-[9rem]"
                >
                  <span aria-hidden className="pointer-events-none absolute inset-x-5 top-0 h-px bg-gradient-to-r from-transparent via-[#C9A15B]/70 to-transparent" />
                  {'badge' in t && t.badge && (
                    <span className={`absolute -top-2.5 left-1/2 inline-flex -translate-x-1/2 items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.14em] shadow-sm ${GOLD}`}>
                      {t.badge.dot && <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-emerald-600 motion-safe:animate-pulse" />}
                      {t.badge.text}
                    </span>
                  )}
                  <span className="transition-transform group-hover:scale-105 motion-reduce:transition-none"><t.Art /></span>
                  <span className="font-display flex min-h-[2.5em] items-center text-[13.5px] font-semibold leading-tight tracking-tight sm:text-[15px]"><span className="line-clamp-2">{t.name}</span></span>
                </Link>
              </li>
            ))}
          </ul>
          <Link href="#portals-heading" className="mx-auto mt-4 flex min-h-11 w-fit items-center gap-2 rounded-full px-4 text-[15px] font-semibold tracking-wide text-[#22101A] no-underline hover:bg-white/70 hover:no-underline">
            <LayoutGrid className="h-[18px] w-[18px] text-[#B08440]" aria-hidden /> All portals
          </Link>

          {/* 4. The live strip: real counts, only those the database answered with. */}
          <Link href="/mandi-weather" className="mt-4 flex min-h-16 items-center gap-3 rounded-2xl bg-white/80 px-4 py-3 text-[#0E3B2C] no-underline shadow-[0_12px_26px_-20px_rgba(14,59,44,0.6)] ring-1 ring-[#C9A15B]/35 backdrop-blur hover:no-underline">
            <span aria-hidden className="flex h-8 items-end gap-[3px]">
              <span className="w-1.5 rounded-sm bg-emerald-500" style={{ height: '40%' }} />
              <span className="w-1.5 rounded-sm bg-emerald-600" style={{ height: '65%' }} />
              <span className="w-1.5 rounded-sm bg-emerald-700" style={{ height: '100%' }} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-bold leading-tight">{live.length ? 'Live on KashRoot today' : 'Today’s mandi rates'}</span>
              <span className="block text-[13px] leading-snug text-[#2E6150]">{live.length ? live.join(' · ') : 'Know the price before you load the truck'}</span>
            </span>
            <span className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-full bg-[#0E3B2C] px-3.5 text-[13px] font-semibold text-[#F3DEB0]">
              See rates <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </span>
          </Link>

          {/* 5. The dark card: paying only after delivery, in three steps. */}
          <section aria-labelledby="escrow-card" className="relative mt-6 overflow-hidden rounded-[1.75rem] bg-[#180E1E] p-5 text-white shadow-[0_30px_60px_-28px_rgba(24,14,30,0.9)] ring-1 ring-[#C9A15B]/40 sm:p-8">
            <div aria-hidden className="pointer-events-none absolute -right-16 -top-20 h-56 w-56 rounded-full bg-[#7A1838]/50 blur-3xl" />
            <div aria-hidden className="pointer-events-none absolute -bottom-24 -left-10 h-56 w-56 rounded-full bg-[#C9A15B]/20 blur-3xl" />
            <div aria-hidden className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-[#E8CF9C] to-transparent" />
            <h2 id="escrow-card" className="font-display relative text-center text-[1.6rem] font-semibold leading-tight tracking-tight sm:text-4xl">Pay only after it arrives</h2>
            <p className="relative mx-auto mt-1.5 max-w-md text-center text-sm text-white/80 sm:text-base">Order from any seller on KashRoot. Check the goods first, then pay the seller directly by UPI.</p>
            <ol className="relative mt-5 grid grid-cols-3 gap-2 sm:gap-4">
              {['Order', 'Check the goods', 'Pay by UPI'].map((step, i) => (
                <li key={step} className="flex flex-col items-center gap-2 rounded-2xl bg-white/[0.05] px-1.5 py-3 text-center ring-1 ring-[#C9A15B]/25">
                  <span className={`font-display grid h-9 w-9 place-items-center rounded-full text-base font-semibold ${GOLD}`}>{i + 1}</span>
                  <span className="text-[13px] font-semibold leading-tight">{step}</span>
                </li>
              ))}
            </ol>
            <Link href="/escrow" className="relative mx-auto mt-5 flex min-h-12 w-full max-w-sm items-center justify-center gap-1.5 rounded-2xl border border-[#C9A15B]/70 bg-[#C9A15B]/10 text-[15px] font-semibold tracking-wide text-[#F3DEB0] no-underline transition hover:bg-[#C9A15B]/20 hover:no-underline">
              How paying after delivery works <ArrowRight className="h-4 w-4" aria-hidden />
            </Link>
          </section>
        </main>
      </div>

      <div className="relative isolate overflow-hidden bg-gradient-to-b from-[#FBF7F0] via-[#FBF7F0] to-white">
        {/* A faint champagne and wine glow behind the page, so it is not one tint from top to bottom. */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 -z-10"
          style={{ backgroundImage: 'radial-gradient(38rem 24rem at 0% 10%, rgba(201,161,91,0.14), transparent 60%), radial-gradient(38rem 24rem at 100% 45%, rgba(122,24,56,0.07), transparent 60%), radial-gradient(40rem 26rem at 0% 85%, rgba(201,161,91,0.12), transparent 60%)' }}
        />
        <div className="mx-auto max-w-7xl space-y-8 px-4 pb-12 pt-6 sm:px-6 lg:px-8">
          <section id="voice-assistant" aria-label="Voice assistant" data-portal="kissan" className="scroll-mt-24">
            <VoiceConcierge />
          </section>

          <section aria-labelledby="fertilizer-heading" data-portal="expert" className="grid gap-6 lg:grid-cols-[1fr_1.6fr] lg:items-start">
            <div className="pt-2 lg:sticky lg:top-24">
              <p className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.3em] text-[#9A7234]"><span aria-hidden className="h-px w-6 bg-gradient-to-r from-transparent to-[#C9A15B]" />Fertilisers and pesticides</p>
              <h2 id="fertilizer-heading" className="font-display mt-3 text-2xl font-semibold tracking-tight text-ink">KashRoot TrueScan — is it genuine?</h2>
              <Link href="/supplies/tester" className="kr-btn-secondary mt-4 min-h-11 gap-1.5 no-underline hover:no-underline">
                Open TrueScan <ArrowRight className="h-4 w-4" aria-hidden />
              </Link>
            </div>
            <FertilizerChecker />
          </section>

          <section aria-labelledby="portals-heading" className="scroll-mt-24">
            {/* The same wine and champagne gold as the season ticket and the pay-after-delivery card. */}
            <div className="relative isolate mb-4 overflow-hidden rounded-[1.75rem] bg-[#22101A] p-5 text-white shadow-[0_30px_60px_-28px_rgba(60,10,30,0.8)] ring-1 ring-[#C9A15B]/40 sm:p-6">
              <div aria-hidden className="pointer-events-none absolute -right-12 -top-16 -z-10 h-48 w-48 rounded-full bg-[#7A1838]/60 blur-3xl" />
              <div aria-hidden className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-[#E8CF9C] to-transparent" />
              <p className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.3em] text-[#E8CF9C]"><span aria-hidden className="h-px w-6 bg-gradient-to-r from-transparent to-[#E8CF9C]" />Every portal</p>
              <h2 id="portals-heading" className="font-display mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">One valley, every trade</h2>
              <p className="mt-1 max-w-xl text-sm text-white/80">Each portal has its own sign-in. Pick yours.</p>
            </div>
            <PortalGrid />
          </section>
        </div>
      </div>
      <SiteFooter tone="light" />
      {/* Room for the phone's bottom bar, so it never covers the footer's last line. */}
      <div aria-hidden className="h-24 bg-white sm:hidden" />
      <HomeBottomBar />
    </>
  );
}
