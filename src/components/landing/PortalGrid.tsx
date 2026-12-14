'use client';

/**
 * Every portal as a small box: the portal's logo (a raised, glossy wine app
 * tile with a gold rim, the same wine and gold as the rest of the home page, so
 * the portals are not a different-looking part) and its name, nothing else,
 * like apps on a phone's home screen. Four across on a phone
 * (two rows), eight across on a wide screen. What a portal is for is still
 * there for whoever needs it: the box's tooltip and its name for screen readers.
 * Each box opens the portal; anyone not signed in to that portal lands on its
 * own sign-in. Admin appears only on an admin's own device (see adminDevice).
 */
import Link from 'next/link';
import { ShieldCheck, type LucideIcon } from 'lucide-react';

import { PORTALS } from '@/lib/auth/roles';
import { useShowAdmin } from '@/lib/client/adminDevice';
import { EIGHT_PORTALS_CONFIG } from '@/lib/portalCardsConfig';

// The same ivory box, gold hairline and lift as the six tool tiles above it, a size smaller.
const BOX =
  'group relative flex h-full min-h-[6.5rem] flex-col items-center justify-start gap-2 rounded-[1.1rem] bg-gradient-to-b from-white to-[#FCF8F1] px-1 pb-2.5 pt-3 text-center text-[#22101A] no-underline shadow-[0_1px_0_#fff_inset,0_2px_4px_-2px_rgba(60,10,30,0.12),0_12px_24px_-18px_rgba(60,10,30,0.4)] ring-1 ring-[#C9A15B]/25 transition duration-300 hover:-translate-y-0.5 hover:no-underline hover:ring-[#C9A15B]/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7A1838] motion-reduce:transition-none motion-reduce:hover:translate-y-0 sm:min-h-[7.5rem] sm:rounded-[1.35rem] sm:pt-4';
// The tool tiles' title type, a step smaller; two lines of room for every name, so the boxes of a row line up.
const NAME = 'font-display flex min-h-[2.5em] items-center text-[12px] font-semibold leading-tight tracking-tight sm:text-[15px]';

function Box({ href, name, about, Icon }: { href: string; name: string; about: string; Icon: LucideIcon }) {
  return (
    <li className="min-w-0">
      <Link href={href} title={about} className={BOX}>
        <span aria-hidden className="pointer-events-none absolute inset-x-4 top-0 h-px bg-gradient-to-r from-transparent via-[#C9A15B]/70 to-transparent" />
        <span aria-hidden className="kr-app-icon transition-transform group-hover:scale-105 motion-reduce:transition-none">
          <Icon className="relative h-[22px] w-[22px] sm:h-6 sm:w-6" strokeWidth={2.1} />
        </span>
        <span className={NAME}>
          <span className="line-clamp-2">{name}</span>
        </span>
        <span className="sr-only">: {about}</span>
      </Link>
    </li>
  );
}

export function PortalGrid() {
  // Admin appears only on an admin's own phone or computer (see adminDevice).
  const showAdmin = useShowAdmin();
  return (
    <ul aria-label="KashRoot portals" className="grid grid-cols-4 gap-2 sm:gap-3 lg:grid-cols-8">
      {EIGHT_PORTALS_CONFIG.map((card) => (
        <Box key={card.id} href={card.href} name={card.shortName} about={card.purpose} Icon={card.icon} />
      ))}
      {showAdmin && <Box href={PORTALS.admin.home} name="Admin" about={PORTALS.admin.tagline} Icon={ShieldCheck} />}
    </ul>
  );
}
