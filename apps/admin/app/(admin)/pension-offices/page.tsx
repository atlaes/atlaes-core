'use client';

import { useQuery } from '@tanstack/react-query';
import { OfficeDetails } from '@/components/calls/OfficeDetails';
import { ErrorText, PageHeader, Spinner } from '@/components/ui';
import { PENSION_OFFICES_KEY, getPensionOffices } from '@/lib/office-calls-api';

/**
 * Pension offices for the caller (handover v1.2 ch. 01). Managers add and
 * rename offices in the Settings.
 */
export default function PensionOfficesPage() {
  const offices = useQuery({
    queryKey: PENSION_OFFICES_KEY,
    queryFn: () => getPensionOffices(),
  });
  return (
    <div>
      <PageHeader
        title="Pension offices"
        subtitle="Hotline, telephone hours and notes, the same for all cases of an office."
      />
      {offices.isLoading ? (
        <Spinner full />
      ) : offices.data ? (
        <ul className="divide-y divide-gray-100 border-y border-gray-200">
          {offices.data.map((o) => (
            <li key={o.id} className="py-3">
              <h2 className="mb-1 text-sm font-semibold text-gray-900">
                {o.name}
              </h2>
              <OfficeDetails office={o} />
            </li>
          ))}
        </ul>
      ) : (
        <ErrorText
          error={offices.error}
          fallback="Could not load the offices"
        />
      )}
    </div>
  );
}
