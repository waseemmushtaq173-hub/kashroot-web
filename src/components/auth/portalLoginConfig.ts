/**
 * Look and copy of each portal's own sign-in page. Complete literal Tailwind
 * classes only (the compiler cannot see built strings).
 */
import {
  Building2,
  FlaskConical,
  Megaphone,
  GraduationCap,
  Leaf,
  MapPinned,
  ShieldCheck,
  ShoppingBag,
  Tractor,
  Warehouse,
  type LucideIcon,
} from 'lucide-react';

import type { SceneMood } from '@/components/three/ValleyScene';
import type { PortalId } from '@/lib/auth/roles';

export interface RoleLoginTheme {
  canvas: string;
  iconTile: string;
  eyebrow: string;
  bullet: string;
  button: string;
  link: string;
  /** focus-visible outline colour for buttons and links. */
  outline: string;
  /** Focus ring colour for inputs. */
  inputFocus: string;
  /** Tint laid over the 3D scene so the story text stays readable. */
  sceneTint: string;
}

export interface PortalLoginCopy {
  icon: LucideIcon;
  mood: SceneMood;
  eyebrow: string;
  headline: string;
  description: string;
  highlights: string[];
  theme: RoleLoginTheme;
}

/**
 * One premium look for every portal's sign-in: deep wine, warm ivory and champagne gold (the home page's
 * palette and BRAND in components/portal/kit). A portal is told apart by its logo, its name and the season of
 * its valley scene, never by a colour of its own, so the whole of KashRoot reads as one house.
 */
const PREMIUM: RoleLoginTheme = {
  canvas: 'bg-gradient-to-b from-[#FBF7F0] via-[#F8F1E7] to-[#F3E9DC]',
  iconTile: 'kr-app-icon',
  eyebrow: 'text-[#E8CF9C]',
  bullet: 'text-[#7A1838]',
  button: 'bg-[#7A1838] bg-gradient-to-b from-[#9E2A4E] via-[#7A1838] to-[#4A0E24] text-white shadow-[0_2px_0_#2A0F1C,0_10px_20px_-8px_rgba(74,14,36,.45)] ring-1 ring-inset ring-[#D6B88C]/40 hover:brightness-110',
  link: 'text-[#7A1838] hover:text-[#4A0E24] hover:underline underline-offset-4',
  outline: 'focus-visible:outline-[#7A1838]',
  inputFocus: 'focus:ring-[#7A1838]',
  sceneTint: 'from-[#22101A]/90 via-[#4A0E24]/75 to-[#7A1838]/50',
};

export const PORTAL_LOGIN: Record<PortalId, PortalLoginCopy> = {
  farmer: {
    icon: Leaf,
    mood: 'spring',
    eyebrow: 'Farmer portal',
    headline: 'Manage your orchards',
    description: 'Track today’s mandi rates, list your harvest and get paid directly by UPI after delivery.',
    highlights: ['Live rates from your nearest mandi', 'List apples, saffron, walnuts and more', 'Payment released only on delivery'],
    theme: PREMIUM,
  },
  buyer: {
    icon: ShoppingBag,
    mood: 'summer',
    eyebrow: 'Buyer portal',
    headline: 'Source authentic produce',
    description: 'Buy saffron, premium apples and dry fruits direct from verified growers — pay only after the goods arrive.',
    highlights: ['Verified growers and traders', 'Compare offers side by side', 'Pay after delivery on every order'],
    theme: PREMIUM,
  },
  kissan: {
    icon: Tractor,
    mood: 'autumn',
    eyebrow: 'Kissan Tools',
    headline: 'Everything the orchard needs',
    description: 'Sprays, nutrients, packaging and tools from verified dealers, delivered to your village.',
    highlights: ['Genuine, batch-coded inputs', 'Cart and order tracking', 'Delivered to your village'],
    theme: PREMIUM,
  },
  rental: {
    icon: Warehouse,
    mood: 'dusk',
    eyebrow: 'Cold storage booking',
    headline: 'Your place in the cold store',
    description: 'See the whole cold store in 3D, choose the chamber and the exact place for your boxes, and pay the owner directly.',
    highlights: ['Whole-store plan and 3D view', 'Choose your own chamber and place', 'Pay the owner directly by UPI'],
    theme: PREMIUM,
  },
  tracking: {
    icon: MapPinned,
    mood: 'winter',
    eyebrow: 'Consignment tracking',
    headline: 'Know where your load is',
    description: 'Look up any registered vehicle carrying your produce and follow it to the market.',
    highlights: ['Vehicle registration lookup', 'Toll-plaza crossings on the route', 'Share status with buyers'],
    theme: PREMIUM,
  },
  dealer: {
    icon: FlaskConical,
    mood: 'autumn',
    eyebrow: 'Agro-dealer portal',
    headline: 'Sell inputs farmers can trust',
    description: 'Register every batch code, keep licences current and let farmers verify what they buy.',
    highlights: ['Batch registry farmers can scan', 'Licence and compliance checklist', 'Verified-dealer badge'],
    theme: PREMIUM,
  },
  expert: {
    icon: GraduationCap,
    mood: 'dusk',
    eyebrow: 'Advisory hub',
    headline: 'Answers from agronomists',
    description: 'Ask about pests, disease and nutrition, order soil tests, and follow trusted spray protocols.',
    highlights: ['Replies from verified experts', 'Disease protocols and SOPs', 'Soil test with a fertiliser plan'],
    theme: PREMIUM,
  },
  trader: {
    icon: Megaphone,
    mood: 'autumn',
    eyebrow: 'Mandi Helpers',
    headline: 'Post today’s mandi rates',
    description: 'Commission agents and traders post each day’s rates for farmers. KashRoot checks who you are, and accurate rates are counted as your paid work.',
    highlights: ['Post rates for your mandi in a minute', 'Rates checked by other traders and farmers', 'Accurate rates earn you payment'],
    theme: PREMIUM,
  },
  admin: {
    icon: ShieldCheck,
    mood: 'dawn',
    eyebrow: 'Governance console',
    headline: 'Keep every trade fair',
    description: 'Verify identities, settle disputes and watch regional trade health. Staff accounts only.',
    highlights: ['KYC review queue', 'Dispute recommendation and resolution', 'Regional trade analytics'],
    theme: PREMIUM,
  },
  hub: {
    icon: Warehouse,
    mood: 'dusk',
    eyebrow: 'KashRoot Hub',
    headline: 'Watch every pickup and order',
    description: 'For KashRoot hub staff: see each order from the orchard gate to the buyer, the vehicles and drivers on the road, and what is waiting at the hub. Team accounts only.',
    highlights: ['Pickups by step, live', 'Vehicle, driver and hub for each order', 'Opens only with the KashRoot team pass'],
    theme: PREMIUM,
  },
  business: {
    icon: Building2,
    mood: 'dawn',
    eyebrow: 'Business admin',
    headline: 'Run your business team',
    description: 'For the owner, managers and staff of a cold store, agro-dealer, shop or helper team: invite your people, confirm bookings, handle orders and set where you are paid. This is not the customer sign-in.',
    highlights: ['Owner, manager and staff roles', 'Bookings and orders for your business only', 'Payout details changed only by the owner, after two-step sign-in'],
    theme: PREMIUM,
  },
};
