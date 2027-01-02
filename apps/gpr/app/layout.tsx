import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import Script from 'next/script';
import { cookieScriptSrc } from '@/lib/third-party';
import { AttributionCapture } from '@/lib/attribution';
import { ClaimStartCapture } from '@/lib/claim-start';
import { FriendCodeCapture } from '@/lib/friend-referral';
import { PAGE_TITLES } from '@/lib/page-titles';
import './globals.css';
import { Providers } from './providers';

const inter = Inter({ subsets: ['latin'] });

export const metadata: Metadata = {
  title: PAGE_TITLES.default,
  description: 'Secure platform for German pension refund applications',
};

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className={inter.className}>
        {/* Consent banner (CookieScript), loaded before the page is
            interactive so it can block anything that needs consent. */}
        <Script
          id="cookiescript"
          src={cookieScriptSrc()}
          strategy="beforeInteractive"
          charSet="UTF-8"
        />
        {/* Every arrival is recorded for attribution (lib/attribution.ts). */}
        <AttributionCapture />
        <ClaimStartCapture />
        <FriendCodeCapture />
        <Providers>
          <div className="min-h-screen bg-gray-50">{children}</div>
        </Providers>
      </body>
    </html>
  );
}
