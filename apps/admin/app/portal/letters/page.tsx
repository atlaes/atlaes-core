import type { Metadata } from 'next';
import { LetterUpload } from '@/components/portal-letters/LetterUpload';

export const metadata: Metadata = { title: 'Posteingang · Kanzleiportal' };

export default function PortalLettersPage() {
  return <LetterUpload />;
}
