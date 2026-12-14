import type { MetadataRoute } from 'next';

/**
 * Lets Chrome (and Android) install KashRoot like an app: "Install KashRoot".
 * Installed, it opens with no signal too (public/sw.js); the shortcuts open
 * the two public pages used most: mandi rates and price comparison.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'KashRoot — trade anything, pay when it arrives',
    short_name: 'KashRoot',
    description: 'Buy and sell anything across Jammu & Kashmir and pay only after delivery: compare prices, live mandi rates and weather, product checks, verified vehicles and tracking.',
    id: '/',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#22101A',
    theme_color: '#7A1838',
    lang: 'en-IN',
    categories: ['business', 'productivity', 'lifestyle'],
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    shortcuts: [
      { name: 'Mandi rates & weather', short_name: 'Mandi rates', url: '/mandi-weather', icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }] },
      { name: 'Compare prices', short_name: 'Compare', url: '/compare-prices', icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }] },
    ],
  };
}
