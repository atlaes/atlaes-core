import { notFound } from 'next/navigation';
import { portalMetadata } from '@/lib/portal/metadata';

export const metadata = portalMetadata('Seite nicht gefunden');

/** Every other address under /portal: the German not-found page. */
export default function PortalUnknownPage() {
  notFound();
}
