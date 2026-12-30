import { LetterUpload } from '@/components/portal-letters/LetterUpload';
import { portalMetadata } from '@/lib/portal/metadata';

export const metadata = portalMetadata('Posteingang');

export default function PortalLettersPage() {
  return <LetterUpload />;
}
