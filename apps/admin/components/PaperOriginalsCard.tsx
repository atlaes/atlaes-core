'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  askForOriginals,
  decideOriginals,
  getOriginals,
  type OriginalsAdminState,
} from '@/lib/paper-originals-api';
import {
  EVENT_TEXT,
  PAPER_STATE,
  PAPER_TEXT,
  decisionText,
  flowText,
  hiddenCard,
  mayAsk,
  nextDecision,
  originalsSummary,
  receiptMailText,
} from '@/lib/paper-originals-rules';
import { PAPER_LABELS } from '@/lib/portal/originals-texts';
import {
  Button,
  ErrorText,
  Field,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

/**
 * Claim page (GPR): the power of attorney and the payment declaration a
 * client signs by hand and posts to the law firm. Only the firm records the
 * receipt. Renders nothing while the flow is off and nothing was recorded,
 * unless the release is refused for want of them.
 */
export function PaperOriginalsCard({
  claimId,
  wrap,
  onChanged,
}: {
  claimId: string;
  wrap: (body: React.ReactNode) => React.ReactNode;
  onChanged: () => void;
}) {
  const queryClient = useQueryClient();
  const key = ['admin-claim', claimId, 'paper-originals'];
  const query = useQuery({
    queryKey: key,
    queryFn: () => getOriginals(claimId),
  });
  const saved = (next: OriginalsAdminState | null) => {
    queryClient.setQueryData(key, next);
    onChanged();
  };
  const [reason, setReason] = useState('');
  const decide = useMutation({
    mutationFn: (needed: boolean) =>
      decideOriginals(claimId, { needed, reason: reason.trim() }),
    onSuccess: (next) => {
      setReason('');
      saved(next);
    },
  });
  const ask = useMutation({
    mutationFn: () => askForOriginals(claimId),
    onSuccess: (r) => saved(r.originals),
  });
  if (query.isError)
    return wrap(
      <ErrorText
        error={query.error}
        fallback="Could not load the paper originals"
      />
    );
  const s = query.data;
  if (!s || hiddenCard(s)) return null;
  const summary = originalsSummary(s);
  const next = nextDecision(s);

  return wrap(
    <div className="space-y-3 text-sm text-gray-700">
      <StatusDot tone={summary.tone}>{summary.text}</StatusDot>
      <p>
        Pension office: {s.office ?? 'not known yet'} · reference {s.reference}
      </p>
      {s.decision && (
        <p>
          {decisionText(s)} · {formatDate(s.decision.at, true)}
          {s.decision.reason ? `: ${s.decision.reason}` : ''}
        </p>
      )}
      {!s.flow.active && <p>{flowText(s.flow)}</p>}
      {s.needed && (
        <ul className="list-disc pl-5">
          {PAPER_LABELS.map(([k]) => (
            <li key={k}>
              {PAPER_TEXT[k]}: {PAPER_STATE[s.papers[k]]}
            </li>
          ))}
        </ul>
      )}
      {s.problemNote && (
        <p className="whitespace-pre-wrap break-words">
          Note of the law firm: {s.problemNote}
        </p>
      )}
      {receiptMailText(s) && <p>{receiptMailText(s)}</p>}
      {mayAsk(s) && (
        <div className="space-y-2">
          <p>
            The e-mail carries the approved guide and names only what is still
            missing. The client prints the forms from the account.
          </p>
          {ask.isError && (
            <ErrorText error={ask.error} fallback="Could not send" />
          )}
          <Button
            size="sm"
            disabled={ask.isPending}
            onClick={() => ask.mutate()}
          >
            {ask.isPending
              ? 'Sending…'
              : s.askedAt
                ? 'E-mail the client again'
                : 'E-mail the client'}
          </Button>
        </div>
      )}
      {ask.isSuccess && (
        <p role="status">
          {ask.data.sent
            ? 'The e-mail has been sent.'
            : 'The e-mail could not be sent. Please try again.'}
        </p>
      )}
      {next !== null && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim()) decide.mutate(next);
          }}
        >
          <Field
            label={
              next
                ? 'Why are originals needed?'
                : 'Why are no originals needed?'
            }
            htmlFor="originals-reason"
            hint="Check with the pension office first. A submission pack built before is built again."
          >
            <input
              id="originals-reason"
              className={inputClass}
              maxLength={1000}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          {decide.isError && (
            <ErrorText error={decide.error} fallback="Could not save" />
          )}
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            disabled={!reason.trim() || decide.isPending}
          >
            {decide.isPending
              ? 'Saving…'
              : next
                ? 'Originals needed'
                : 'No originals needed'}
          </Button>
        </form>
      )}
      {s.history.length > 0 && (
        <ul className="space-y-1 text-xs text-gray-500">
          {s.history.map((h, i) => (
            <li key={`${h.at}-${i}`}>
              {formatDate(h.at, true)} · {EVENT_TEXT[h.event] ?? h.event}
              {h.papers.length
                ? ` (${h.papers.map((k) => PAPER_TEXT[k]).join(', ')})`
                : ''}
              {h.receivedOn ? ` · post of ${formatDate(h.receivedOn)}` : ''}
              {h.by ? ` · ${h.by}` : ''}
              {h.note ? ` · ${h.note}` : ''}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
