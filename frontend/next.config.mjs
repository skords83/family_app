import withPWA from '@ducanh2912/next-pwa';
import { buildInfo } from './buildInfo.mjs';

const pwa = withPWA({
  dest: 'public',
  disable: process.env.NODE_ENV === 'development',
  register: true,
  skipWaiting: true,
  cleanupOutdatedCaches: true,
  workboxOptions: {
    clientsClaim: true,
    runtimeCaching: [
      { urlPattern: /\/api\/timetable(?:\/|\?|$)/, handler: 'NetworkOnly' },
      { urlPattern: /\/api\/heating(?:\/|\?|$)/, handler: 'NetworkOnly' },
      { urlPattern: /\/api\/smarthome(?:\/|\?|$)/, handler: 'NetworkOnly' },
      // NFC grants and parent-only Donetick data must never be replayed from Cache Storage.
      {
        urlPattern: /\/api\/donetick(?:\/|\?|$)/,
        handler: 'NetworkOnly',
      },
      // SSE-Endpoint und events-Route niemals cachen
      {
        urlPattern: /\/api\/events/,
        handler: 'NetworkOnly',
      },
      // Schreibende Requests niemals cachen
      {
        urlPattern: ({ request }) =>
          request.method === 'POST' ||
          request.method === 'PATCH' ||
          request.method === 'DELETE',
        handler: 'NetworkOnly',
      },
      // Kalender: immer zuerst das Netz, damit gelöschte Termine sofort verschwinden.
      // StaleWhileRevalidate lieferte jeweils die Antwort des vorherigen Abrufs.
      // Der Cache dient nur als Offline-Rückfall; das Backend markiert veraltete Daten selbst.
      {
        urlPattern: /\/api\/widgets\/calendar(?:\?|$)/,
        handler: 'NetworkFirst',
        options: {
          cacheName: 'calendar-cache',
          networkTimeoutSeconds: 10,
          expiration: { maxEntries: 2, maxAgeSeconds: 60 * 60 * 24 },
          cacheableResponse: { statuses: [200] },
        },
      },
      // API GET-Calls: bei Offline letzten Stand zeigen
      {
        urlPattern: /\/api\/.*/,
        handler: 'StaleWhileRevalidate',
        options: {
          cacheName: 'api-cache',
          expiration: {
            maxEntries: 50,
            maxAgeSeconds: 60 * 60 * 2,
          },
          cacheableResponse: {
            statuses: [200],
          },
        },
      },
      // Statische Assets: Netz bevorzugen, bei Ausfall Cache
      {
        urlPattern: /^https?.*/,
        handler: 'NetworkFirst',
        options: {
          cacheName: 'static-cache',
          expiration: {
            maxEntries: 100,
            maxAgeSeconds: 60 * 60 * 24,
          },
          networkTimeoutSeconds: 10,
        },
      },
    ],
  },
});

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'export',
  experimental: {cpus: 2},
  // Inlined at build time; shown only in the parent system overview.
  env: buildInfo(),
  images: { unoptimized: true,
    remotePatterns: [
      { protocol: 'https', hostname: '**' },
      { protocol: 'http', hostname: '**' },
    ],
  },
};
export default pwa(nextConfig);
