'use client';

import Link from 'next/link';
import { Button } from '@/components/ui';
import { day, eur } from '@/lib/funds-received-rules';
import {
  matchReasons,
  type CustomerMatch,
  type FoundRecords,
} from '@/lib/payout-customer-rules';
import { Notice } from './fields';

/** The records that may be this person, with what was paid and charged. */
export function RecordMatches({
  found,
  useLabel,
  busy,
  onUse,
}: {
  found: FoundRecords;
  useLabel: string;
  busy: boolean;
  onUse: (match: CustomerMatch) => void;
}) {
  const { matches, oldProcess, outside } = found;
  if (!matches.length && !oldProcess.length && !outside.length)
    return (
      <p className="text-sm text-gray-600">
        No record fits this name, these numbers or this e-mail address.
      </p>
    );
  return (
    <div className="space-y-3">
      {outside.map((o) => (
        <Notice key={o.reference}>
          The reference {o.reference} is handled outside the platform by{' '}
          {o.responsible}. Mark this item as handled outside too, or take that
          back first.
        </Notice>
      ))}
      {oldProcess.map((text) => (
        <Notice key={text}>
          Paid by the process before the platform: {text}
        </Notice>
      ))}
      {matches.length > 0 && (
        <div className="rounded-md border border-amber-200 px-3 py-2">
          <p className="text-sm font-medium text-gray-900">
            {matches.some((m) => m.strong)
              ? 'This mandate has a case already'
              : 'These records may be the same person'}
          </p>
          <ul className="divide-y divide-gray-100">
            {matches.map((m) => (
              <li
                key={m.claimId}
                className="flex flex-col gap-2 py-2 sm:flex-row sm:items-start sm:justify-between"
              >
                <div className="min-w-0 text-sm text-gray-700">
                  <Link
                    href={`/claims/${m.claimId}`}
                    target="_blank"
                    className="break-words text-brand-dark hover:underline"
                  >
                    {[
                      m.name || 'Unnamed case',
                      m.lawFirmRef && `AZ ${m.lawFirmRef}`,
                      m.vsnr,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Link>
                  <p className="break-words text-xs text-gray-500">
                    {matchReasons(m)} · {m.payoutOnly && 'payout customer, '}
                    {m.status}
                    {m.email && ` · ${m.email}`}
                  </p>
                  {m.hold && (
                    <p className="break-words text-xs text-red-700">
                      Stopped: {m.hold}
                    </p>
                  )}
                  {m.payouts.map((p, i) => (
                    <p key={i} className="break-words text-xs text-gray-700">
                      Payment {eur(p.amountEur)}, value date {day(p.valueDate)}{' '}
                      · fee {eur(p.feeEur)} ·{' '}
                      {p.invoiceNumber
                        ? `invoice ${p.invoiceNumber}`
                        : 'no invoice'}{' '}
                      · {p.status.replace(/_/g, ' ')}
                    </p>
                  ))}
                </div>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy}
                  onClick={() => onUse(m)}
                >
                  {useLabel}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
