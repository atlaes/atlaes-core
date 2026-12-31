'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { useCan } from '@/contexts/AuthContext';
import type { CallCase, CallHistoryEntry } from '@/lib/office-calls-api';
import { CaseDatesList } from '@/components/CaseDatesCard';
import { CaseContacts } from '@/components/calls/CaseContacts';
import { OfficeDetails } from '@/components/calls/OfficeDetails';
import { Fact, FactGroup, Pill, formatDate } from '@/components/ui';

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-gray-200 pt-3">
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">
        {title}
      </h3>
      {children}
    </section>
  );
}

function History({ entries }: { entries: CallHistoryEntry[] }) {
  if (!entries.length)
    return <p className="text-sm text-gray-500">No contact yet.</p>;
  return (
    <ol className="space-y-3 text-sm">
      {entries.map((h) => (
        <li key={h.id}>
          <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
            <span>
              {formatDate(h.date)}
              {h.loggedBy ? ` · ${h.loggedBy}` : ''}
              {h.personReached ? ` · spoke to ${h.personReached}` : ''}
            </span>
            {h.current && <Pill tone="good">Counts now</Pill>}
            {!h.reached && <Pill>Nobody reached</Pill>}
            {h.uncertain && <Pill tone="wait">Not certain</Pill>}
            {h.correctedById && <Pill tone="wait">Corrected later</Pill>}
            {h.correctsId && <Pill>Correction</Pill>}
          </div>
          <p
            className={`whitespace-pre-line ${
              h.correctedById ? 'text-gray-500' : 'text-gray-900'
            }`}
          >
            {h.outcome}
          </p>
          {h.clientNote && (
            <p className="text-gray-700">
              For the client update (
              {h.told
                ? 'an update went out since'
                : 'the client has not seen this'}
              ): {h.clientNote}
            </p>
          )}
          {h.newOffice && (
            <p className="text-gray-700">New office named: {h.newOffice}</p>
          )}
          {h.nextDue && (
            <p className="text-xs text-gray-500">
              Next follow-up set for {formatDate(h.nextDue)}
            </p>
          )}
        </li>
      ))}
    </ol>
  );
}

/** Everything the person on the phone needs; `children` is the form. */
export function CallCaseView({
  data,
  children,
}: {
  data: CallCase;
  children: ReactNode;
}) {
  const caseStaff = useCan()('cases.work');
  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="min-w-0 space-y-6">
        <Part title="Result of the call">{children}</Part>
        <Part title="Call history">
          <History entries={data.history} />
        </Part>
      </div>
      <div className="space-y-6">
        <FactGroup title="For the office">
          <Fact label="Client" value={data.clientName} />
          <Fact
            label="Date of birth"
            value={data.dateOfBirth ? formatDate(data.dateOfBirth) : null}
          />
          <Fact label="Insurance number" value={data.vsnr} />
          <Fact label="Law firm reference" value={data.reference} />
          <Fact label="Case manager" value={data.communicationOwner} />
        </FactGroup>
        <Part title={data.office ?? 'No pension office on the case yet'}>
          {data.directory ? (
            <OfficeDetails key={data.directory.id} office={data.directory} />
          ) : (
            data.office && (
              <p className="text-sm text-gray-500">
                This office is not in the directory. A manager can add it in
                Settings.
              </p>
            )
          )}
        </Part>
        <Part title="Contact for this case">
          <CaseContacts claimId={data.claimId} contacts={data.contacts} />
        </Part>
        <Part title="All dates">
          <CaseDatesList data={data} />
        </Part>
        <Part title="Letters">
          {data.correspondence.length === 0 ? (
            <p className="text-sm text-gray-500">Nothing on file.</p>
          ) : (
            <ul className="space-y-1 text-sm text-gray-700">
              {data.correspondence.map((l) => (
                <li key={l.id}>
                  {formatDate(l.date)}: {l.title} (
                  {l.direction === 'sent' ? 'sent' : 'received'})
                </li>
              ))}
            </ul>
          )}
          <p className="mt-1 text-xs text-gray-500">
            {caseStaff ? (
              <Link
                href={`/claims/${data.claimId}`}
                className="text-brand-dark hover:underline"
              >
                Open the claim to read them
              </Link>
            ) : (
              'Ask the case manager for the content.'
            )}
          </p>
        </Part>
      </div>
    </div>
  );
}
