'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import { keepTask } from '@/lib/staff-home-rules';
import {
  CHANNEL_LABELS,
  LETTER_TABS,
  letterActions,
  pageLabel,
  parseTab,
  type LetterTab,
} from '@/lib/letter-queue-rules';
import { OutsideForm, OutsideStatus } from '@/components/OutsideHandoff';
import {
  DecisionOverride,
  OVERRIDE_REASON_MIN,
} from '@/components/DecisionOverride';
import {
  assignLetter,
  closeAsDuplicate,
  completeLetter,
  dismissLetter,
  getLetter,
  getLetterFile,
  getLetterPage,
  getLettersToTransfer,
  MATCH_REASON_LABELS,
  isNotADecision,
  needsDecisionConfirmation,
  NEXT_STEP_LABELS,
  readLetterAgain,
  searchLetterCases,
  transferLetters,
  type AdminLetter,
  type CaseRef,
} from '@/lib/letters-api';
import { useScrollToHash } from '@/components/home/useScrollToHash';
import { AskReviewForm } from '@/components/InternalReviewsCard';
import { selectedPassage } from '@/lib/internal-review-rules';
import { LETTER_TYPE_LABELS } from '@/components/portal-letters/api';
import {
  Button,
  EmptyState,
  ErrorText,
  Field,
  PageHeader,
  Pill,
  Spinner,
  StatusDot,
  formatBytes,
  formatDate,
  inputClass,
  type Tone,
} from '@/components/ui';
import { LetterRejectionPanel } from '@/components/RejectionCard';

/**
 * The one queue for DRV letters of every route (handover ch. 05): Needs
 * matching (no sure case), To review (the next step is open) and Handled.
 * The sidebar count is the first two together, which is also what the page
 * shows first. Nothing on the case moves until someone acts here.
 */

const TYPE_TONE: Record<AdminLetter['letterType'], Tone> = {
  refund_decision: 'good',
  document_request: 'wait',
  rejection: 'bad',
  other: 'neutral',
};

const caseLabel = (c: CaseRef) =>
  [c.name ?? 'Unnamed case', c.lawFirmRef ? `AZ ${c.lawFirmRef}` : null, c.vsnr]
    .filter(Boolean)
    .join(' · ');

const todayIso = () => new Date().toISOString().slice(0, 10);

function stateOf(l: AdminLetter): { tone: Tone; text: string } {
  if (l.status === 'dismissed') return { tone: 'neutral', text: 'Dismissed' };
  if (l.status === 'outside')
    return l.outside?.acknowledgedAt
      ? { tone: 'good', text: 'Handled outside' }
      : { tone: 'wait', text: 'Outside · not acknowledged' };
  if (l.status === 'needs_review')
    return { tone: 'wait', text: 'Needs a case' };
  if (l.nextStepStatus === 'pending')
    return { tone: 'info', text: 'Filed · next step open' };
  return {
    tone: 'good',
    text: l.nextStepAction ? NEXT_STEP_LABELS[l.nextStepAction] : 'Done',
  };
}

export default function LettersPage() {
  const params = useSearchParams();
  const router = useRouter();
  const tab = parseTab(params.get('tab'));
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const list = useQuery({
    queryKey: ['admin-letters', 'queue', tab, q.trim(), page],
    queryFn: () => getLetterPage({ tab, q: q.trim(), page }),
    placeholderData: keepPreviousData,
  });
  // The link of a staff task names its letter. It is shown first and open,
  // also when it is on another tab or page.
  const wanted = params.get('letter');
  const linked = useQuery({
    queryKey: ['admin-letters', 'one', wanted],
    queryFn: () => getLetter(wanted!),
    enabled: !!wanted,
  });
  useScrollToHash(!!linked.data, wanted ?? '', wanted && `letter-${wanted}`);
  const open = (key: LetterTab) => {
    setPage(1);
    router.replace(
      `/letters?${keepTask(params, key === 'pending' ? {} : { tab: key })}`
    );
  };
  const counts = list.data?.counts;
  const letters = list.data?.letters.filter((l) => l.id !== linked.data?.id);
  const paging =
    list.data && pageLabel(list.data.page, list.data.pageSize, list.data.total);

  return (
    <div>
      <PageHeader
        title="DRV letters"
        subtitle="Letters of the pension office from every route: the law firm, clients, and e-mails staff uploaded. Letters without a sure case need matching; matched letters wait until you release the next step. Nothing happens on a case automatically."
      />
      <TransferNotice />
      {linked.data && (
        <div className="mb-6">
          <LetterCard key={linked.data.id} letter={linked.data} initiallyOpen />
        </div>
      )}
      {linked.isError && (
        <div className="mb-6">
          <ErrorText
            error={linked.error}
            fallback="Could not load the letter"
          />
        </div>
      )}
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3 border-b border-gray-200">
        <div className="flex gap-1" role="tablist" aria-label="DRV letters">
          {LETTER_TABS.map(({ key, label }) => (
            <button
              key={key}
              role="tab"
              aria-selected={tab === key}
              onClick={() => open(key)}
              className={`-mb-px border-b-2 px-3 py-2 text-sm ${
                tab === key
                  ? 'border-brand-dark font-medium text-brand-dark'
                  : 'border-transparent text-gray-500 hover:text-gray-800'
              }`}
            >
              {label}
              {counts ? ` (${counts[key]})` : ''}
            </button>
          ))}
        </div>
        <input
          type="search"
          aria-label="Search letters"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
          placeholder="Search name, VSNR, Aktenzeichen, file"
          className={`${inputClass} mb-2 sm:w-72`}
        />
      </div>
      {tab === 'pending' ? (
        <p className="mb-3 text-sm text-gray-600">
          All pending letters{counts ? ` (${counts.pending})` : ''}: to match
          and to review.
        </p>
      ) : (
        <button
          onClick={() => open('pending')}
          className="mb-3 text-sm text-brand-dark hover:underline"
        >
          Show all pending letters{counts ? ` (${counts.pending})` : ''}
        </button>
      )}
      {list.isLoading && <Spinner />}
      {list.isError && (
        <ErrorText error={list.error} fallback="Could not load letters" />
      )}
      {list.data?.total === 0 && (
        <EmptyState
          title={
            q.trim()
              ? 'No letter found'
              : tab === 'handled'
                ? 'No handled letters yet'
                : 'No letters waiting'
          }
          hint={
            q.trim()
              ? 'The search covers this tab only.'
              : 'Letters come from the partner portal, from clients, and from “Upload DRV letter” on a claim.'
          }
        />
      )}
      <div className="space-y-3">
        {letters?.map((l) => (
          <LetterCard key={l.id} letter={l} initiallyOpen={false} />
        ))}
      </div>
      {paging && (
        <div className="mt-4 flex items-center gap-3 text-sm text-gray-600">
          <Button
            size="sm"
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >
            Previous
          </Button>
          <span>{paging}</span>
          <Button
            size="sm"
            disabled={page * list.data!.pageSize >= list.data!.total}
            onClick={() => setPage(page + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </div>
  );
}

/** Letters clients uploaded before the queue took them; for managers. */
function TransferNotice() {
  const manager = useCan()('tasks.manage');
  const refresh = useRefresh();
  const waiting = useQuery({
    queryKey: ['admin-letters', 'transfer'],
    queryFn: getLettersToTransfer,
    enabled: manager,
  });
  const transfer = useMutation({
    mutationFn: transferLetters,
    onSuccess: refresh,
  });
  if (!manager || !waiting.data) return null;
  return (
    <div className="mb-4 space-y-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <p>
        {waiting.data} letter{waiting.data === 1 ? '' : 's'} from clients came
        in before this queue took them. Adding them reads each file and creates
        a task for it; clients get no message.
      </p>
      <Button
        size="sm"
        disabled={transfer.isPending}
        onClick={() => transfer.mutate()}
      >
        {transfer.isPending ? 'Adding…' : 'Add the next letters'}
      </Button>
      {transfer.data && transfer.data.failed > 0 && (
        <p>{transfer.data.failed} could not be added. Try again later.</p>
      )}
      {transfer.isError && (
        <ErrorText error={transfer.error} fallback="Could not add them" />
      )}
    </div>
  );
}

/** Rejection wording in a letter that is not filed as a rejection. */
const unexpectedRejection = (l: AdminLetter) =>
  l.rejectionWording && l.letterType !== 'rejection';

function LetterCard({
  letter: l,
  initiallyOpen,
}: {
  letter: AdminLetter;
  initiallyOpen: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const s = stateOf(l);
  return (
    <div
      id={`letter-${l.id}`}
      className="scroll-mt-24 rounded-lg border border-gray-200 bg-white"
    >
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full flex-col gap-2 px-4 py-3 text-left sm:flex-row sm:items-center sm:gap-4"
      >
        <div className="min-w-0 flex-1">
          <p className="break-words text-sm font-medium text-gray-900">
            {l.fileName}
          </p>
          <p className="mt-0.5 break-words text-xs text-gray-500">
            {l.firm?.name ?? CHANNEL_LABELS[l.channel]} ·{' '}
            {formatDate(l.createdAt, true)}
            {l.uploadedBy ? ` · ${l.uploadedBy}` : ''}
          </p>
          <p className="mt-0.5 break-words text-xs text-gray-600">
            {l.case
              ? caseLabel(l.case)
              : (MATCH_REASON_LABELS[l.matchReason] ?? l.matchReason)}
            {!l.case && l.knownCase ? `: ${caseLabel(l.knownCase)}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {unexpectedRejection(l) && <Pill tone="bad">Rejection wording</Pill>}
          <Pill tone={TYPE_TONE[l.letterType]}>
            {LETTER_TYPE_LABELS[l.letterType]}
          </Pill>
          <StatusDot tone={s.tone}>{s.text}</StatusDot>
        </div>
      </button>
      {open && <LetterDetail letter={l} />}
    </div>
  );
}

function LetterDetail({ letter: l }: { letter: AdminLetter }) {
  const file = useQuery({
    queryKey: ['admin-letter-file', l.id],
    queryFn: () => getLetterFile(l.id),
    staleTime: 4 * 60_000,
  });
  const x = l.extracted;
  const refresh = useRefresh();
  const can = letterActions(l);
  const readAgain = useMutation({
    mutationFn: () => readLetterAgain(l.id),
    onSuccess: refresh,
  });
  const letterText = useRef<HTMLPreElement>(null);
  const [passage, setPassage] = useState('');
  // Kept until another part is marked: clicking elsewhere clears the marking.
  const readSelection = () => {
    const marked = selectedPassage(window.getSelection(), letterText.current);
    if (marked) setPassage(marked);
  };
  return (
    <div className="grid gap-5 border-t border-gray-100 px-4 py-4 lg:grid-cols-2">
      <div className="min-w-0 space-y-3">
        {unexpectedRejection(l) && (
          <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
            This letter contains rejection wording. Open it and check what is
            refused before you take the next step.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3 text-sm">
          {file.data?.url ? (
            <a
              href={file.data.url}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-brand-dark hover:underline"
            >
              Open letter
            </a>
          ) : (
            <span className="text-gray-500">
              {file.isLoading ? 'Loading file…' : 'File preview unavailable'}
            </span>
          )}
          <span className="text-xs text-gray-400">
            {l.fileType} · {formatBytes(l.fileSize)}
          </span>
        </div>
        {file.data?.url && l.fileType === 'application/pdf' && (
          <iframe
            src={file.data.url}
            title={l.fileName}
            className="hidden h-[480px] w-full rounded border border-gray-200 lg:block"
          />
        )}
        {file.data?.url && l.fileType !== 'application/pdf' && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={file.data.url}
            alt={l.fileName}
            className="max-h-[480px] w-full rounded border border-gray-200 object-contain"
          />
        )}
        <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-gray-500">Came in</dt>
          <dd className="break-words">
            {CHANNEL_LABELS[l.channel]}
            {l.emailFrom ? ` (from ${l.emailFrom})` : ''}
          </dd>
          <dt className="text-gray-500">Received</dt>
          <dd>{formatDate(l.receivedDate ?? l.createdAt)}</dd>
          {l.intakeNote && (
            <>
              <dt className="text-gray-500">Note</dt>
              <dd className="break-words">{l.intakeNote}</dd>
            </>
          )}
          <dt className="text-gray-500">VSNR</dt>
          <dd className="break-words">{x?.vsnr.join(', ') || '—'}</dd>
          <dt className="text-gray-500">Aktenzeichen</dt>
          <dd className="break-words">{x?.az.join(', ') || '—'}</dd>
          <dt className="text-gray-500">Name</dt>
          <dd className="break-words">{x?.name || '—'}</dd>
          <dt className="text-gray-500">Letter date</dt>
          <dd>{x?.letterDate ? formatDate(x.letterDate) : '—'}</dd>
          <dt className="text-gray-500">Matched by</dt>
          <dd>
            {l.matchMethod
              ? l.matchMethod === 'admin'
                ? 'ATLAES'
                : MATCH_REASON_LABELS[l.matchMethod]
              : '—'}
          </dd>
        </dl>
        {l.ocrError && (
          <p className="text-sm text-red-700">OCR: {l.ocrError}</p>
        )}
        {can.readAgain && (
          <div className="space-y-1">
            <Button
              size="sm"
              disabled={readAgain.isPending}
              onClick={() => readAgain.mutate()}
            >
              {readAgain.isPending ? 'Reading…' : 'Read again'}
            </Button>
            {readAgain.isError && (
              <ErrorText error={readAgain.error} fallback="Could not read it" />
            )}
          </div>
        )}
        {l.sameFile.length > 0 && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
            The same file also came in another way:{' '}
            {l.sameFile.map((f, i) => (
              <span key={f.id}>
                {i > 0 && ', '}
                <Link
                  href={`/letters?letter=${f.id}`}
                  className="font-medium underline"
                >
                  {CHANNEL_LABELS[f.channel]}, {formatDate(f.createdAt)}
                </Link>
              </span>
            ))}
            . Handle one and close the other with a note.
          </p>
        )}
        {l.ocrText && (
          <details className="text-sm">
            <summary className="cursor-pointer text-gray-600">
              Recognised text
            </summary>
            <p className="mt-2 text-xs text-gray-500">
              Mark a passage to use it in an internal review.
            </p>
            <pre
              ref={letterText}
              onMouseUp={readSelection}
              onTouchEnd={readSelection}
              onKeyUp={readSelection}
              tabIndex={0}
              className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded bg-gray-50 p-3 text-xs text-gray-700"
            >
              {l.ocrText}
            </pre>
          </details>
        )}
      </div>
      <div className="min-w-0 space-y-5">
        <CaseSection letter={l} />
        {can.verifyOnClaim && l.knownCase && (
          <p className="text-sm text-gray-700">
            The client uploaded this as the refund decision. Verify and publish
            it, or reject the upload, on the claim; this letter closes with it.{' '}
            <Link
              href={`/claims/${l.knownCase.claimId}#payout`}
              className="font-medium text-brand-dark underline"
            >
              Open payout
            </Link>
          </p>
        )}
        {l.decisionPublishedAt && <DuplicateHint letter={l} />}
        <InternalReview letter={l} passage={passage} />
        <LetterRejectionPanel letterId={l.id} reads={l.letterType === 'rejection'} onChanged={refresh} />
        {can.nextStep && <NextStep letter={l} />}
        {can.handOver && (
          <OutsideForm item="letter" id={l.id} onChanged={refresh} />
        )}
        {l.outside && (
          <OutsideStatus
            item="letter"
            id={l.id}
            outside={l.outside}
            mayTakeBack={can.takeBack}
            onChanged={refresh}
          />
        )}
        {l.nextStepStatus === 'done' && !l.outside && (
          <p className="text-sm text-gray-600">
            {l.nextStepAction ? NEXT_STEP_LABELS[l.nextStepAction] : 'Done'}{' '}
            {l.handledBy ? `by ${l.handledBy} ` : ''}
            {formatDate(l.handledAt, true)}
            {l.handledNote ? ` — ${l.handledNote}` : ''}
          </p>
        )}
        {l.status === 'dismissed' && (
          <p className="text-sm text-gray-600">
            Dismissed {l.handledBy ? `by ${l.handledBy} ` : ''}
            {formatDate(l.handledAt, true)} — {l.handledNote}
          </p>
        )}
      </div>
    </div>
  );
}

/** A question to a manager; the letter and its next step stay as they are. */
function InternalReview({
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

function DuplicateHint({ letter: l }: { letter: AdminLetter }) {
  const refresh = useRefresh();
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

function useRefresh() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ['admin-letters'] });
    qc.invalidateQueries({ queryKey: ['admin-letter-count'] });
  };
}

function CaseSection({ letter: l }: { letter: AdminLetter }) {
  const refresh = useRefresh();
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
              placeholder="e.g. general notice, blank scan"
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

function NextStep({ letter: l }: { letter: AdminLetter }) {
  const refresh = useRefresh();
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
  const [confirmed, setConfirmed] = useState(false);
  const [override, setOverride] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');

  const complete = useMutation({
    mutationFn: () =>
      completeLetter(
        l.id,
        action === 'record_decision'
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
            : { action, note: note.trim() }
      ),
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
  const ready =
    action === 'record_decision'
      ? (!blocked || overridden) &&
        !!receivedAt &&
        !notificationDate === !objectionDeadline &&
        (!mustConfirm || confirmed || overridden)
      : action === 'notify_client'
        ? !!customerAction.trim()
        : !!note.trim();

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
