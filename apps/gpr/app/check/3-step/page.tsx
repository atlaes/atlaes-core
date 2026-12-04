import type { Metadata } from 'next';
import EligibilityContainer from '@/components/eligibility/EligibilityContainer';
import { geoCountryFromHeaders } from '@/lib/geo-country';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export const metadata: Metadata = {
  title: 'Check your eligibility | Germany Pension Refund',
  description:
    'A few quick questions on citizenship, residence and your German contributions — see whether we can file your German pension refund before you sign up.',
};

/** `?mode=calc` opens the calculator mode (brief 2026-11-13 § 1). */
export default function CheckPage({
  searchParams,
}: {
  searchParams?: { [key: string]: string | string[] | undefined };
}) {
  const mode = searchParams?.mode;
  return (
    <EligibilityContainer
      flowType={mode === 'calc' ? 'calc' : '3-step'}
      geoCountry={geoCountryFromHeaders()}
    />
  );
}
