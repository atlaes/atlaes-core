'use client';

import { useState } from 'react';
import type { EscrowRelease } from '@/lib/escrow-payout-api';
import { ManagerOnly } from '@/components/ManagerOnly';
import { Button, Field, inputClass } from '@/components/ui';

/**
 * The client withdrew from the contract and this payout, or our share of it,
 * is not sent yet: it waits, and a manager can let it go on. Every case type. A matched GPR
 * payout that is not signed has its own box (EscrowPayoutCard, Readiness).
 */
export function PayoutWithdrawalHold({
  r,
  busy,
  onContinue,
}: {
  r: EscrowRelease;
  busy: boolean;
  onContinue: (reason: string) => void;
}) {
  const [note, setNote] = useState('');
  const id = `withdrawal-note-${r.releaseId}`;
  if (!r.withdrawalOpen) return null;
  if (r.status === 'open' && r.readiness.gated) return null;
  return (
    <div className="space-y-2 rounded-md bg-amber-50 p-3 text-amber-900">
      <p className="font-medium">
        {r.clientPaid
          ? 'Our share is on hold: the client withdrew from the contract'
          : 'On hold: the client withdrew from the contract'}
      </p>
      <p className="text-xs">
        {r.clientPaid
          ? 'The client has been paid. Our share is still open, and the law firm cannot record it.'
          : 'Nothing may be sent, and nobody can record a payment.'}{' '}
        The payout goes on once the withdrawal is settled as not effective, or
        when a manager decides that it goes on although the withdrawal counts.
      </p>
      {r.transferReportOpen && (
        <p className="text-xs font-medium">
          The law firm reported a transfer of this payout as sent. A manager
          answers that report first; after that the payout can go on.
        </p>
      )}
      {r.readiness.decisionHold && (
        <p className="text-xs font-medium">{r.readiness.decisionHold}</p>
      )}
      {r.readiness.uncheckedNote && (
        <p className="text-xs font-medium">{r.readiness.uncheckedNote}</p>
      )}
      <ManagerOnly capability="money.approve_difference">
        <Field label="Why should the payout go on?" htmlFor={id}>
          <textarea
            id={id}
            rows={2}
            maxLength={1000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className={inputClass}
          />
        </Field>
        <Button
          variant="primary"
          disabled={
            busy ||
            !note.trim() ||
            r.transferReportOpen ||
            !!r.readiness.decisionHold
          }
          onClick={() => onContinue(note.trim())}
        >
          {r.status === 'signed' ? 'Let the payout go on' : 'Invite anyway'}
        </Button>
      </ManagerOnly>
    </div>
  );
}
