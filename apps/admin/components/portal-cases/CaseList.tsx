'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { getFirmClaims } from '@/lib/law-firm-api';
import { caseState } from '@/lib/portal/case-state';
import { LOAD_FAILED, portalError } from '@/lib/portal/errors';
import { count, fmtDate } from '@/lib/portal/format';
import { identifierLabel } from '@/lib/portal/labels';
import { EarlyOriginalsCard } from './EarlyOriginalsCard';
import { RetryButton } from '@/components/portal/reload-button';
import { Spinner } from '@/components/ui';
import {
  Chip,
  Note,
  PortalColumn,
  PortalPagination,
} from '@/components/portal/ui';

const PAGE_SIZE = 24;

/**
 * Postausgang (Figma 1031:5127; wording from the launch handover, chapter
 * 11). Only released cases: no search, no status view. The API already
 * limits the list to cases to post and to those posted in the last 24
 * hours or re-released.
 */
export function CaseList() {
  const [page, setPage] = useState(1);

  const claimsQuery = useQuery({
    queryKey: ['firm-claims', page],
    queryFn: () => getFirmClaims({ page, limit: PAGE_SIZE }),
  });
  const data = claimsQuery.data;

  return (
    <PortalColumn>
      <header className="flex flex-col gap-2.5">
        <h1 className="text-[32px] font-extrabold leading-[1.15] tracking-[-0.32px] text-[#181818]">
          Postausgang
        </h1>
        <p className="text-[15px] leading-[1.5] text-[#4b4f58]">
          Mandate bleiben nach dem Speichern des Versanddatums noch 24 Stunden
          verfügbar.
        </p>
        {data && data.total > 0 && (
          <p className="text-[13px] font-semibold leading-[1.4] text-[#8c8c8c]">
            {count(data.total, 'Mandat', 'Mandate')}
          </p>
        )}
      </header>

      {claimsQuery.isLoading ? (
        <Spinner full />
      ) : claimsQuery.isError ? (
        <div className="flex flex-col gap-2">
          <Note tone="error">
            {portalError(claimsQuery.error, LOAD_FAILED)}
          </Note>
          <RetryButton onRetry={() => claimsQuery.refetch()} />
        </div>
      ) : data && data.claims.length > 0 ? (
        <>
          <ul className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {data.claims.map((claim) => {
              const state = caseState(claim);
              const ident = claim.caseIdentifier;
              return (
                <li key={claim.id}>
                  <Link
                    href={`/portal/claims/${claim.id}`}
                    className="group flex h-full flex-col items-start gap-4 rounded-[20px] border border-[#c6c6c6] bg-white p-6 transition-colors hover:border-[#002691] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5e8cd9]"
                  >
                    <Chip tone={state.tone}>{state.label}</Chip>
                    {state.detail && (
                      <p
                        className={
                          state.kind === 'stopped'
                            ? 'w-full rounded-[12px] bg-[#fdecea] px-3.5 py-2.5 text-[13px] font-semibold leading-[1.5] text-[#b42318]'
                            : 'text-[13px] leading-[1.4] text-[#4b4f58]'
                        }
                      >
                        {state.detail}
                      </p>
                    )}
                    <p className="text-[20px] font-bold leading-[1.3] text-[#181818]">
                      {claim.claimantName || 'Name fehlt'}
                    </p>
                    {ident && (
                      <div className="flex flex-col gap-1 font-semibold leading-[1.4]">
                        <span className="text-[12px] text-[#8c8c8c]">
                          {identifierLabel(ident.label)}
                        </span>
                        <span className="text-[15px] text-[#181818]">
                          {ident.value || '—'}
                        </span>
                      </div>
                    )}
                    <p className="text-[13px] leading-[1.4] text-[#8c8c8c]">
                      Freigegeben am{' '}
                      {fmtDate(claim.releasedAt ?? claim.assignedAt)}
                    </p>
                    <span className="mt-auto text-[14px] font-bold leading-[1.4] text-[#002691] group-hover:underline">
                      Mandat öffnen →
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          <PortalPagination
            page={data.page}
            limit={data.limit}
            total={data.total}
            onPage={setPage}
          />
        </>
      ) : (
        <div className="flex flex-col items-center gap-2 rounded-[20px] border border-dashed border-[#c6c6c6] bg-[#f1f1f1] px-10 py-12 text-center">
          <p className="text-[16px] font-semibold leading-[1.4] text-[#4b4f58]">
            Zurzeit befinden sich keine Mandate im Postausgang.
          </p>
        </div>
      )}
      <EarlyOriginalsCard />
    </PortalColumn>
  );
}
