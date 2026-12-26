import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import './globals.css';
import ChromeGate from '@/components/ui/ChromeGate';

const inter = Inter({ subsets: ['latin'] });

export const metadata: Metadata = {
  title: 'Family Organizer',
  description: 'Family wall calendar and organizer',

};

export const viewport = { width: 'device-width', initialScale: 1, userScalable: false };
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="de">
      <head>
        <link
          rel="stylesheet"
          href="https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@3.x/dist/tabler-icons.min.css"
        />
        <link rel="manifest" href="/manifest.json" />
        <meta name="theme-color" content="#f0ede6" media="(prefers-color-scheme: light)" />
        <meta name="theme-color" content="#2b3029" media="(prefers-color-scheme: dark)" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="default" />
      </head>
      <body
        className={inter.className}
        style={{
          height: '100dvh',
          display: 'flex',
          overflow: 'hidden',
          margin: 0,
        }}
      >
        <ChromeGate>{children}</ChromeGate>
      </body>
    </html>
  );
}