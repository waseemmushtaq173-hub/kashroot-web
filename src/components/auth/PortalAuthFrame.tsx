'use client';

/**
 * PortalAuthFrame — the look shared by a portal's sign-in and create-account
 * pages: the portal's story over its live 3D valley on one side, the form on
 * the other. Every portal wears the same wine, ivory and gold (copy and scene
 * mood come from portalLoginConfig); controls are 44 px, never bigger.
 */
import Link from 'next/link';
import type { ReactNode } from 'react';
import { ArrowLeft, Check } from 'lucide-react';

import { PORTAL_LOGIN } from '@/components/auth/portalLoginConfig';
import { Emblem, Wordmark } from '@/components/brand/Emblem';
import { HelpButton } from '@/components/layout/HelpButton';
import { ValleyScene } from '@/components/three/ValleyScene';
import type { PortalId } from '@/lib/auth/roles';
import { brandSerif } from '@/lib/fonts';
import { InAppBrowserNotice } from '@/components/auth/InAppBrowserNotice';

export function PortalAuthFrame({ portal, labelledBy, children }: { portal: PortalId; labelledBy: string; children: ReactNode }) {
  const copy = PORTAL_LOGIN[portal];
  const { theme } = copy;
  const Icon = copy.icon;
  const focusRing = `focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ${theme.outline}`;

  return (
    <div className={`relative isolate flex min-h-[100svh] items-start justify-center overflow-hidden px-4 py-3 sm:py-16 ${theme.canvas}`}>
      <div className="grid w-full max-w-5xl overflow-hidden rounded-[1.75rem] bg-white/70 shadow-[0_28px_70px_-24px_rgba(74,14,36,0.35)] ring-1 ring-[#D6B88C]/70 backdrop-blur-2xl lg:grid-cols-[1.05fr_1fr]">
        {/* Story over the live 3D valley. */}
        <section className="relative isolate overflow-hidden px-4 pb-4 pt-3 text-white sm:min-h-[220px] sm:p-10 lg:flex lg:min-h-[620px] lg:flex-col lg:justify-start lg:gap-12">
          {/* Deep wine under the valley: where the 3D scene is not drawn (small phones, no WebGL) the header is still rich, never grey. */}
          <div aria-hidden className="absolute inset-0 -z-20 bg-gradient-to-br from-[#8E2246] via-[#5A1230] to-[#2A0F1C]" />
          <ValleyScene mood={copy.mood} className="-z-20" />
          <div aria-hidden className={`absolute inset-0 -z-10 bg-gradient-to-tr ${theme.sceneTint}`} />
          {/* A champagne gold hairline where the story meets the form. */}
          <div aria-hidden className="absolute inset-x-0 bottom-0 h-px bg-gradient-to-r from-transparent via-[#E8CF9C] to-transparent lg:inset-x-auto lg:inset-y-0 lg:right-0 lg:h-auto lg:w-px lg:bg-gradient-to-b" />

          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <Link href="/" className={`inline-flex min-h-11 items-center gap-2 rounded-xl text-white no-underline hover:no-underline ${focusRing}`}>
              <Emblem className="h-8 w-8 drop-shadow-[0_4px_12px_rgba(0,0,0,0.35)] sm:h-9 sm:w-9" />
              <Wordmark className={`${brandSerif.className} text-lg text-white`} />
            </Link>
            <div className="flex items-center gap-2">
              {/* Most needed here: someone who cannot sign in. */}
              <HelpButton />
              <Link href="/" className={`inline-flex min-h-11 items-center gap-1.5 rounded-full bg-[#22101A]/25 px-3 text-sm font-semibold text-white no-underline ring-1 ring-[#E8CF9C]/55 backdrop-blur transition hover:bg-[#22101A]/40 hover:no-underline ${focusRing}`}>
                <ArrowLeft className="h-4 w-4" aria-hidden /> <span className="hidden sm:inline">Back to home</span><span className="sm:hidden">Home</span>
              </Link>
            </div>
          </div>
          <div className="mt-2 flex items-center gap-3 sm:mt-8 sm:block lg:mt-0">
            {/* On a phone the logo sits beside the name, so the header stays short. */}
            <span data-depth className={`grid h-11 w-11 shrink-0 place-items-center rounded-[14px] sm:h-14 sm:w-14 sm:rounded-2xl ${theme.iconTile}`}>
              <Icon className="h-[22px] w-[22px] sm:h-6 sm:w-6" aria-hidden />
            </span>
            <div className="min-w-0">
              <p className={`text-[11px] font-semibold uppercase tracking-[0.18em] sm:mt-5 sm:text-xs ${theme.eyebrow}`}>{copy.eyebrow}</p>
              <h1 className="font-display mt-0.5 text-xl font-semibold leading-tight tracking-tight text-white drop-shadow-sm [text-wrap:balance] sm:mt-2 sm:text-4xl">{copy.headline}</h1>
            </div>
            <p className="sr-only">{copy.description}</p>
            <ul className="mt-6 hidden space-y-2.5 sm:block">
              {copy.highlights.map((item) => (
                <li key={item} className="flex items-start gap-2.5 text-sm font-medium text-white">
                  <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-[#F6E4BC] shadow-sm ring-1 ring-[#C6A45B]/60">
                    <Check className={`h-3.5 w-3.5 ${theme.bullet}`} aria-hidden />
                  </span>
                  {item}
                </li>
              ))}
            </ul>
          </div>
          <p className="mt-8 hidden text-xs text-white/80 lg:mt-auto lg:block">Pay-after-delivery trade · Verified growers, traders and buyers</p>
        </section>

        {/* On a phone the padding leaves room for hCaptcha's 300 px checkbox inside the check card (no overflow, no jump). */}
        <section aria-labelledby={labelledBy} className="min-w-0 bg-[#FFFCF7]/90 px-4 py-5 text-slate-900 sm:p-10">
          <InAppBrowserNotice />
          {children}
        </section>
      </div>
    </div>
  );
}
