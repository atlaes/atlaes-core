'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { letterActions } from '@/lib/letter-queue-rules';
import {
  handledBlock,
  officeDateNote,
  waitingText,
} from '@/lib/letter-action-rules';
import {
  DecisionOverride,
  OVERRIDE_REASON_MIN,
} from '@/components/DecisionOverride';
import {
  assignLetter,
  closeAsDuplicate,
  completeLetter,
  dismissLetter,
  isNotADecision,
  MATCH_REASON_LABELS,
  needsDecisionConfirmation,
  NEXT_STEP_LABELS,
  searchLetterCases,
  type AdminLetter,
  type CaseRef,
} from '@/lib/letters-api';
import { AskReviewForm } from '@/components/InternalReviewsCard';
import { PayoutCustomerButton } from '@/components/payout-customers/PayoutCustomerForm';
import { OriginalNotice } from '@/components/letters/LetterBadges';
import {
  Button,
  ErrorText,
  Field,
  formatDate,
  inputClass,
  type Tone,
} from '@/components/ui';

/**
 * The work on a DRV letter: its case, the internal review and the next
 * step. On the letters page and on the full-screen review.
 */

export const caseLabel = (c: CaseRef) =>
  [c.name ?? 'Unnamed case', c.lawFirmRef ? `AZ ${c.lawFirmRef}` : null, c.vsnr]
    .filter(Boolean)
    .join(' · ');

const todayIso = () => new Date().toISOString().slice(0, 10);

export function stateOf(l: AdminLetter): { tone: Tone; text: string } {
  if (l.status === 'dismissed') return { tone: 'neutral', text: 'Dismissed' };
  if (l.status === 'outside')
    return l.outside?.acknowledgedAt
      ? { tone: 'good', text: 'Handled outside' }
      : { tone: 'wait', text: 'Outside · not acknowledged' };
  if (l.status === 'needs_review')
    return { tone: 'wait', text: 'Needs a case' };
  if (l.nextStepStatus === 'pending')
    return {
      tone: 'info',
      text: waitingText(l.actions) ?? 'Filed · next step open',
    };
  return {
    tone: 'good',
    text: l.nextStepAction ? NEXT_STEP_LABELS[l.nextStepAction] : 'Done',
  };
}

/** A question to a manager; the letter and its next step stay as they are. */
export function InternalReview({
  letter: l,
  passage,
}: {
  letter: AdminLetter;
  passage: string;
}) {
  const [asking, setAsking] = useState(false);
  const [sent, setSent] = useState(false);
  return (
    <section className="space-y-2">
      <h3 className="text-xs font-medium uppercase tracking-wide text-gray-500">
        Internal review
      </h3>
      {!l.case ? (
        <p className="text-sm text-gray-600">
          File the letter to a case first, then you can ask for an internal
          review.
        </p>
      ) : l.caseType !== 'drv_refund' ? (
        <p className="text-sm text-gray-600">
          Internal reviews are for GPR claims only. This letter is filed to
          another service.
        </p>
      ) : asking ? (
        <AskReviewForm
          // Marked while the form is open: the form takes the new passage.
          passage={passage}
          claimId={l.case.claimId}
          letterId={l.id}
          onClose={() => setAsking(false)}
          onSaved={() => {
            setAsking(false);
            setSent(true);
          }}
        />
      ) : (
        <>
          {passage && (
            <blockquote className="max-h-24 overflow-auto whitespace-pre-wrap break-words border-l-2 border-gray-300 pl-3 text-sm text-gray-700">
              {passage}
            </blockquote>
          )}
          <Button
            size="sm"
            onClick={() => {
              setSent(false);
              setAsking(true);
            }}
          >
            Ask for internal review
          </Button>
        </>
      )}
      {sent && l.case && (
        <p role="status" className="text-sm text-emerald-700">
          Question saved.{' '}
          <Link
            href={`/claims/${l.case.claimId}#internal-reviews`}
            className="font-medium underline"
          >
            See it on the claim
          </Link>
        </p>
      )}
    </section>
  );
}

export function DuplicateHint({ letter: l }: { letter: AdminLetter }) {
  const refresh = useRefreshLetters();
  const close = useMutation({
    mutationFn: () => closeAsDuplicate(l.id),
    onSuccess: refresh,
  });
  return (
    <div className="space-y-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <p>
        A decision was published on {formatDate(l.decisionPublishedAt)}: check
        whether this is the same letter.
      </p>
      <Button
        size="sm"
        disabled={close.isPending}
        onClick={() => close.mutate()}
      >
        Same letter: close as duplicate
      </Button>
      {close.isError && (
        <ErrorText error={close.error} fallback="Could not close it" />
      )}
    </div>
  );
}

export function useRefreshLetters() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ['admin-letters'] });
    qc.invalidateQueries({ queryKey: ['admin-letter-count'] });
    qc.invalidateQueries({ queryKey: ['admin-rejections'] });
    qc.invalidateQueries({ queryKey: ['admin-letter-actions'] });
  };
}

export function CaseSection({ letter: l }: { letter: AdminLetter }) {
  const refresh = useRefreshLetters();
  const [changing, setChanging] = useState(!l.case);
  const [q, setQ] = useState('');
  const [dismissNote, setDismissNote] = useState('');
  const search = useQuery({
    queryKey: ['admin-letter-cases', l.id, q],
    queryFn: () => searchLetterCases(l.id, q),
    enabled: q.trim().length >= 2,
  });
  const assign = useMutation({
    mutationFn: (claimId: string) => assignLetter(l.id, claimId),
    onSuccess: () => {
      setChanging(false);
      refresh();
    },
  });
  const dismiss = useMutation({
    mutationFn: () => dismissLetter(l.id, dismissNote.trim()),
    onSuccess: refresh,
  });
  const editable = letterActions(l).match;

  const pick = (c: CaseRef) => (
    <li
      key={c.claimId}
      className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center sm:justify-between"
    >
      <span className="break-words text-sm text-gray-800">{caseLabel(c)}</span>
      <Button
        size="sm"
        variant="primary"
        disabled={assign.isPending}
        onClick={() => assign.mutate(c.claimId)}
      >
        File to this case
      </Button>
    </li>
  );

  return (
    <section className="space-y-2">
      <h3 className="text-xs font-medium uppercase tracking-wide text-gray-500">
        Case
      </h3>
      {l.case ? (
        <p className="text-sm">
          <Link
            href={`/claims/${l.case.claimId}`}
            className="font-medium text-brand-dark hover:underline"
          >
            {caseLabel(l.case)}
          </Link>
          {l.caseType === 'drv_refund' && (
            <Link
              href={`/claims/${l.case.claimId}?askLetter=${l.id}#client-requests`}
              className="ml-3 text-brand-dark hover:underline"
            >
              Ask the client for documents
            </Link>
          )}
        </p>
      ) : (
        <p className="text-sm text-gray-600">
          {MATCH_REASON_LABELS[l.matchReason] ?? l.matchReason}
        </p>
      )}
      {editable && !l.case && l.knownCase && (
        <div>
          <p className="text-xs text-gray-500">
            Handed in for this case. Compare it with the letter first.
          </p>
          <ul>{pick(l.knownCase)}</ul>
        </div>
      )}
      {editable && l.case && !changing && (
        <Button size="sm" onClick={() => setChanging(true)}>
          Wrong case? Change
        </Button>
      )}
      {editable && changing && (
        <div className="space-y-2">
          {l.candidates.length > 0 && (
            <div>
              <p className="text-xs text-gray-500">Suggested</p>
              <ul className="divide-y divide-gray-100">
                {l.candidates
                  .filter(
                    (c) =>
                      c.claimId !== l.case?.claimId &&
                      c.claimId !== l.knownCase?.claimId
                  )
                  .map(pick)}
              </ul>
            </div>
          )}
          <Field
            label={
              l.firm ? `Search ${l.firm.name}'s cases` : 'Search GPR cases'
            }
            htmlFor={`q-${l.id}`}
          >
            <input
              id={`q-${l.id}`}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Name, VSNR or Aktenzeichen"
              className={inputClass}
            />
          </Field>
          {search.data && (
            <ul className="divide-y divide-gray-100">
              {search.data.length === 0 && (
                <li className="py-2 text-sm text-gray-500">No case found.</li>
              )}
              {search.data
                .filter((c) => c.claimId !== l.case?.claimId)
                .map(pick)}
            </ul>
          )}
          {assign.isError && (
            <ErrorText error={assign.error} fallback="Could not file" />
          )}
          {l.case && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setChanging(false)}
            >
              Cancel
            </Button>
          )}
        </div>
      )}
      {editable &&
        (!l.case || changing) &&
        l.letterType === 'refund_decision' && (
          <PayoutCustomerButton
            source={{ letterId: l.id }}
            useLabel="File to this case"
            busy={assign.isPending}
            onUse={(m) => assign.mutate(m.claimId)}
            onCreated={refresh}
          />
        )}
      {letterActions(l).dismiss && (
        <div className="space-y-2 border-t border-gray-100 pt-3">
          <Field
            label="Not a case letter? Dismiss with a note"
            htmlFor={`dismiss-${l.id}`}
          >
            <input
              id={`dismiss-${l.id}`}
              value={dismissNote}
              onChange={(e) => setDismissNote(e.target.value)}
              placeholder="e.g. general notice, advertising"
              className={inputClass}
            />
          </Field>
          <Button
            size="sm"
            variant="danger"
            disabled={!dismissNote.trim() || dismiss.isPending}
            onClick={() => dismiss.mutate()}
          >
            Dismiss
          </Button>
          {dismiss.isError && (
            <ErrorText error={dismiss.error} fallback="Could not dismiss" />
          )}
        </div>
      )}
    </section>
  );
}

export function NextStep({ letter: l }: { letter: AdminLetter }) {
  const refresh = useRefreshLetters();
  const preferred =
    l.letterType === 'refund_decision'
      ? 'record_decision'
      : l.letterType === 'document_request'
        ? 'notify_client'
        : 'mark_handled';
  const [action, setAction] = useState<
    'record_decision' | 'notify_client' | 'mark_handled'
  >(preferred);
  const [receivedAt, setReceivedAt] = useState(
    l.receivedDate ?? l.createdAt.slice(0, 10)
  );
  const [notificationDate, setNotificationDate] = useState('');
  const [objectionDeadline, setObjectionDeadline] = useState('');
  const [customerAction, setCustomerAction] = useState('');
  const [due, setDue] = useState('');
  const [source, setSource] = useState<'customer' | 'file'>('customer');
  const [note, setNote] = useState('');
  const [blank, setBlank] = useState<number[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [override, setOverride] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');

  const complete = useMutation({
    mutationFn: () =>
      completeLetter(l.id, {
        blankPages: blank,
        ...(action === 'record_decision'
          ? {
              action,
              receivedAt,
              notificationDate: notificationDate || null,
              objectionDeadline: objectionDeadline || null,
              confirmRefundDecision: confirmed,
              decisionTypeOverride: override ? overrideReason.trim() : null,
              note: note.trim() || null,
            }
          : action === 'notify_client'
            ? {
                action,
                customerAction: customerAction.trim(),
                customerActionDue: due || null,
                infoRequestSource: source,
                note: note.trim() || null,
              }
            : { action, note: note.trim() }),
      }),
    onSuccess: refresh,
  });
  // Not a decision by default: a rejection, or the extraction said so. Any
  // other letter not clearly read as one needs a person who read it.
  const isRejection = l.letterType === 'rejection';
  const blocked = isRejection || isNotADecision(complete.error);
  const overridden =
    override && overrideReason.trim().length >= OVERRIDE_REASON_MIN;
  const hideForm = isRejection && !override;
  const mustConfirm =
    l.letterType !== 'refund_decision' ||
    needsDecisionConfirmation(complete.error);
  const noText = l.reading?.blankPages ?? [];
  const officeDate = officeDateNote(l.reading, formatDate);
  const filled =
    action === 'record_decision'
      ? (!blocked || overridden) &&
        !!receivedAt &&
        !notificationDate === !objectionDeadline &&
        (!mustConfirm || confirmed || overridden)
      : action === 'notify_client'
        ? !!customerAction.trim()
        : !!note.trim();
  const waits = action === 'mark_handled' ? handledBlock(l.actions) : null;
  const ready = !waits && filled && noText.every((p) => blank.includes(p));

  const options = [
    ['record_decision', 'Record decision'],
    ['notify_client', 'Notify client'],
    ['mark_handled', 'Mark handled'],
  ] as const;

  return (
    <section className="space-y-3">
      <h3 className="text-xs font-medium uppercase tracking-wide text-gray-500">
        Next step
      </h3>
      <OriginalNotice letter={l} />
      <div className="flex flex-wrap gap-2">
        {options.map(([key, label]) => (
          <button
            key={key}
            onClick={() => setAction(key)}
            className={`rounded-md border px-3 py-1.5 text-sm ${
              action === key
                ? 'border-brand-dark bg-brand-light font-medium text-brand-dark'
                : 'border-gray-300 text-gray-700 hover:bg-gray-50'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {waits && <p className="text-sm text-amber-900">{waits}</p>}
      {action === 'record_decision' && isRejection && (
        <p className="text-sm text-red-700">
          This letter reads as a rejection, so it is not recorded as a refund
          decision. A manager uses “Record DRV rejection” above.
        </p>
      )}
      {action === 'record_decision' && (blocked || override) && (
        <DecisionOverride
          id={l.id}
          open={override}
          reason={overrideReason}
          onOpen={setOverride}
          onReason={setOverrideReason}
        />
      )}
      {action === 'record_decision' && !hideForm && (
        <>
          <p className="text-sm text-gray-600">
            Records this Bescheid on the case. It stays internal until it is
            verified and published under “Escrow payout” on the claim. Enter the
            notification date and the formal objection deadline once Vividius
            verified both; they are never calculated. Without them the case gets
            an urgent alert.
          </p>
          <Field
            label={l.firm ? 'Received by the firm on' : 'Received on'}
            htmlFor={`rec-${l.id}`}
          >
            <input
              id={`rec-${l.id}`}
              type="date"
              max={todayIso()}
              value={receivedAt}
              onChange={(e) => setReceivedAt(e.target.value)}
              className={inputClass}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label="Notification date (verified)"
              htmlFor={`notified-${l.id}`}
            >
              <input
                id={`notified-${l.id}`}
                type="date"
                max={todayIso()}
                value={notificationDate}
                onChange={(e) => setNotificationDate(e.target.value)}
                className={inputClass}
              />
            </Field>
            <Field
              label="Formal objection deadline (verified)"
              htmlFor={`deadline-${l.id}`}
            >
              <input
                id={`deadline-${l.id}`}
                type="date"
                value={objectionDeadline}
                onChange={(e) => setObjectionDeadline(e.target.value)}
                className={inputClass}
              />
            </Field>
          </div>
          {mustConfirm && !blocked && !override && (
            <label className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-gray-800">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                {l.rejectionWording && (
                  <strong className="block text-red-700">
                    This letter also contains rejection wording. Check what is
                    refused before you confirm.
                  </strong>
                )}
                The letter was not clearly read as a refund decision. I opened
                it and confirm that the pension office grants the refund.
              </span>
            </label>
          )}
        </>
      )}
      {action === 'notify_client' && (
        <>
          <p className="text-sm text-gray-600">
            Logs the DRV request on the client-update case and drafts the update
            (E2A when the client must act, E2B when we answer from the file).
            You still review and send it on the claim page.
          </p>
          <p
            className={`text-sm ${officeDate.unconfirmed ? 'text-amber-900' : 'text-gray-600'}`}
          >
            {officeDate.text}{' '}
            {officeDate.unconfirmed && (
              <Link href={`/letters/${l.id}`} className="font-medium underline">
                Open the full-screen review
              </Link>
            )}
          </p>
          <Field label="What the DRV asks for" htmlFor={`ca-${l.id}`}>
            <textarea
              id={`ca-${l.id}`}
              rows={2}
              value={customerAction}
              onChange={(e) => setCustomerAction(e.target.value)}
              className={inputClass}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label="Client has to answer by"
              htmlFor={`due-${l.id}`}
              hint="Shown in the e-mail. Without it the draft keeps a placeholder you have to fill in."
            >
              <input
                id={`due-${l.id}`}
                type="date"
                value={due}
                onChange={(e) => setDue(e.target.value)}
                className={inputClass}
              />
            </Field>
            <Field label="Who answers" htmlFor={`src-${l.id}`}>
              <select
                id={`src-${l.id}`}
                value={source}
                onChange={(e) =>
                  setSource(e.target.value as 'customer' | 'file')
                }
                className={inputClass}
              >
                <option value="customer">The client (E2A)</option>
                <option value="file">We answer from the file (E2B)</option>
              </select>
            </Field>
          </div>
        </>
      )}
      <Field
        label={action === 'mark_handled' ? 'Note (required)' : 'Note'}
        htmlFor={`note-${l.id}`}
      >
        <input
          id={`note-${l.id}`}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className={inputClass}
        />
      </Field>
      {noText.map((page) => (
        <div
          key={page}
          className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-gray-800"
        >
          <p>
            No text was found on page {page}: look at the scan. If something
            stands there, have a German reader check the original in the{' '}
            <Link href={`/letters/${l.id}`} className="font-medium underline">
              full-screen review
            </Link>
            .
          </p>
          <label className="mt-2 flex items-center gap-2">
            <input
              type="checkbox"
              checked={blank.includes(page)}
              onChange={(e) =>
                setBlank(
                  e.target.checked
                    ? [...blank, page]
                    : blank.filter((p) => p !== page)
                )
              }
            />
            Page {page} is blank
          </label>
        </div>
      ))}
      <Button
        variant="primary"
        disabled={!ready || complete.isPending}
        onClick={() => complete.mutate()}
      >
        {complete.isPending
          ? 'Working…'
          : options.find(([k]) => k === action)![1]}
      </Button>
      {complete.isError && (
        <ErrorText error={complete.error} fallback="Could not complete" />
      )}
    </section>
  );
}
