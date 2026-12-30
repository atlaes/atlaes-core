'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  recordDecisionFromFile,
  type DecisionFile,
  type DecisionRecipient,
} from '@/lib/escrow-payout-api';
import { isNotADecision, needsDecisionConfirmation } from '@/lib/letters-api';
import {
  DecisionOverride,
  OVERRIDE_REASON_MIN,
} from '@/components/DecisionOverride';
import {
  Button,
  ErrorText,
  Field,
  formatDate,
  inputClass,
} from '@/components/ui';

const ORIGIN: Record<DecisionFile['origin'], string> = {
  letter: 'DRV letter',
  correspondence: 'correspondence',
  client_letter: 'letter from the client',
  client_task: 'upload for a client task',
};

/** The decision is on the case already, filed as something else. */
export function DecisionFromFile({
  claimId,
  today,
  files,
  onDone,
}: {
  claimId: string;
  today: string;
  files: DecisionFile[];
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [documentId, setDocumentId] = useState('');
  const [receivedAt, setReceivedAt] = useState('');
  const [recipient, setRecipient] = useState<DecisionRecipient>('law_firm');
  const [confirmed, setConfirmed] = useState(false);
  const [override, setOverride] = useState(false);
  const [reason, setReason] = useState('');
  const record = useMutation({
    mutationFn: () =>
      recordDecisionFromFile(claimId, {
        documentId,
        receivedAt,
        recipient,
        confirmRefundDecision: confirmed,
        decisionTypeOverride: override ? reason.trim() : null,
      }),
    onSuccess: onDone,
  });
  if (!open)
    return (
      <Button onClick={() => setOpen(true)}>
        Record a decision from a file on this claim
      </Button>
    );
  const blocked = isNotADecision(record.error);
  const overridden = override && reason.trim().length >= OVERRIDE_REASON_MIN;
  const mustConfirm = needsDecisionConfirmation(record.error);
  return (
    <div className="space-y-2 rounded-md border border-gray-200 p-3">
      <p className="text-xs text-gray-600">
        The file is used as it is, without a second upload. The decision stays
        internal until it is verified and published.
      </p>
      <div className="grid gap-2 sm:grid-cols-3">
        <Field label="File" htmlFor="decision-file">
          <select
            id="decision-file"
            value={documentId}
            onChange={(e) => setDocumentId(e.target.value)}
            className={inputClass}
          >
            <option value="">Choose a file</option>
            {files.map((f) => (
              <option key={f.documentId} value={f.documentId}>
                {f.fileName} ({ORIGIN[f.origin]}
                {f.addedAt ? `, ${formatDate(f.addedAt)}` : ''})
              </option>
            ))}
          </select>
        </Field>
        <Field label="Received by" htmlFor="decision-file-recipient">
          <select
            id="decision-file-recipient"
            value={recipient}
            onChange={(e) => setRecipient(e.target.value as DecisionRecipient)}
            className={inputClass}
          >
            <option value="law_firm">Law firm</option>
            <option value="client">Client</option>
            <option value="atlaes">ATLAES</option>
          </select>
        </Field>
        <Field label="Received on" htmlFor="decision-file-received">
          <input
            id="decision-file-received"
            type="date"
            max={today}
            value={receivedAt}
            onChange={(e) => setReceivedAt(e.target.value)}
            className={inputClass}
          />
        </Field>
      </div>
      {(blocked || override) && (
        <DecisionOverride
          id="decision-file"
          open={override}
          reason={reason}
          onOpen={setOverride}
          onReason={setReason}
        />
      )}
      {(mustConfirm || confirmed) && (
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
            className="mt-0.5"
          />
          I opened the file and confirm that the pension office grants the
          refund.
        </label>
      )}
      <div className="flex gap-2">
        <Button
          variant="primary"
          disabled={
            record.isPending ||
            !documentId ||
            !receivedAt ||
            (mustConfirm && !confirmed) ||
            ((blocked || override) && !overridden)
          }
          onClick={() => record.mutate()}
        >
          {record.isPending ? 'Reading the file…' : 'Record for the check'}
        </Button>
        <Button onClick={() => setOpen(false)}>Cancel</Button>
      </div>
      {record.isError && (
        <ErrorText
          error={record.error}
          fallback="Could not record the decision"
        />
      )}
    </div>
  );
}
