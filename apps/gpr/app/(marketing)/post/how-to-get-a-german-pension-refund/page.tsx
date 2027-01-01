import type { Metadata } from 'next';
import {
  GuidePage,
  guideMetadata,
} from '@/components/marketing/article/GuidePage';

export function generateMetadata(): Metadata {
  return guideMetadata();
}

export default function Page() {
  return <GuidePage />;
}
