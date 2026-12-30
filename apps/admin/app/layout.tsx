import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import { headers } from 'next/headers';
import './globals.css';
import { DOCUMENT_LANG_HEADER } from '@/lib/portal/document-lang';
import { Providers } from './providers';

const inter = Inter({ subsets: ['latin'] });

export const metadata: Metadata = {
  title: 'CompanyPension Operations',
  description: 'Ops admin and partner law-firm portal for pension refund claims',
};

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const lang = headers().get(DOCUMENT_LANG_HEADER) === 'de' ? 'de' : 'en';
  return (
    <html lang={lang}>
      <body className={inter.className}>
        <Providers>
          <div className="min-h-screen bg-gray-50">{children}</div>
        </Providers>
      </body>
    </html>
  );
}
