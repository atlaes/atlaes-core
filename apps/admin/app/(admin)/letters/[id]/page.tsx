'use client';

import { useParams } from 'next/navigation';
import { LetterReviewScreen } from '@/components/letters/LetterReviewScreen';

/** One DRV letter on the full screen. */
export default function LetterReviewPage() {
  const { id } = useParams<{ id: string }>();
  return <LetterReviewScreen key={id} id={id} />;
}
