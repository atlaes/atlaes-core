'use client';

import { useEffect, useRef, useState, type MouseEvent } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CHANNEL_LABELS, letterActions } from '@/lib/letter-queue-rules';
import { selectedPassage } from '@/lib/internal-review-rules';
import {
  caseState,
  clampPage,
  currentValue,
  factOf,
  factText,
  isFreshLink,
  LINK_FRESH_MS,
  openItems,
  originalNotice,
  readAgainLater,
  pdfPage,
  suggestedSteps,
  togglePane,
  type Pane,
} from '@/lib/letter-review-rules';
import {
  askForTranslation,
  checkOriginal,
  getLetterReview,
  reviewKey,
  type LetterReview,
  type OriginalOutcome,
} from '@/lib/letter-review-api';
import {
  getLetter,
  getLetterFile,
  MATCH_REASON_LABELS,
  type AdminLetter,
} from '@/lib/letters-api';
import { OutsideForm, OutsideStatus } from '@/components/OutsideHandoff';
import { StaffTasksCard } from '@/components/StaffTasksCard';
import {
  CaseSection,
  caseLabel,
  DuplicateHint,
  InternalReview,
  NextStep,
  stateOf,
  useRefreshLetters,
} from '@/components/letters/LetterWork';
import { LetterActions } from '@/components/letters/LetterActions';
import { LetterFacts, useDecideFact } from '@/components/letters/LetterFacts';
import {
  Button,
  ErrorText,
  Field,
  Pill,
  Spinner,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';
import { LetterRejectionPanel } from '@/components/RejectionCard';

const date = (iso: string) => formatDate(iso);
const BANNER = {
  good: 'bg-emerald-50 text-emerald-900',
  bad: 'bg-red-50 text-red-800',
  wait: 'bg-amber-50 text-amber-900',
  info: 'bg-blue-50 text-blue-900',
  neutral: 'bg-gray-50 text-gray-700',
};

/**
 * Full-screen review of a DRV letter (handover v1.2 ch. 05): the German
 * original left, the English working translation right, on the same page;
 * above what is known and open, below the work.
 */
export function LetterReviewScreen({ id }: { id: string }) {
  const letter = useQuery({
    queryKey: ['admin-letters', 'one', id],
    queryFn: () => getLetter(id),
  });
  const review = useQuery({
    queryKey: reviewKey(id),
    queryFn: () => getLetterReview(id),
    // Until the translation is there.
    refetchInterval: ({ state }) =>
      ['waiting', 'running'].includes(state.data?.translation.status ?? '')
        ? 5000
        : false,
  });
  const failed = letter.error ?? review.error;
  return (
    <div className="fixed inset-0 z-50 overflow-auto bg-white">
      {letter.data && review.data ? (
        <Review letter={letter.data} review={review.data} />
      ) : (
        <div className="space-y-4 p-6">
          <Back id={id} />
          {failed ? (
            <ErrorText error={failed} fallback="Could not load the letter" />
          ) : (
            <Spinner />
          )}
        </div>
      )}
    </div>
  );
}

const Back = ({ id }: { id: string }) => (
  <Link
    href={`/letters?letter=${id}`}
    className="text-sm text-brand-dark hover:underline"
  >
    ← DRV letters
  </Link>
);

function Review({
  letter: l,
  review,
}: {
  letter: AdminLetter;
  review: LetterReview;
}) {
  const [page, setPage] = useState(1);
  const [passage, setPassage] = useState('');
  const refresh = useRefreshLetters();
  const can = letterActions(l);
  const open = can.match || can.verifyOnClaim;
  const reading = useRef<HTMLDivElement>(null);
  const goTo = (n: number) => {
    setPage(clampPage(n, review.pages.length));
    reading.current?.scrollIntoView({ block: 'start' });
  };
  return (
    <div className="mx-auto max-w-[1800px] space-y-5 px-4 py-4 sm:px-6">
      <Back id={l.id} />
      <Header letter={l} review={review} />
      <div ref={reading}>
        <Panes
          letter={l}
          review={review}
          page={page}
          onPage={(n) => setPage(clampPage(n, review.pages.length))}
          onPassage={setPassage}
        />
      </div>
      <OriginalCheck letter={l} review={review} open={open} />
      <TechnicalDetails letter={l} review={review} onPassage={setPassage} />
      <div className="grid gap-6 border-t border-gray-200 pt-5 lg:grid-cols-2">
        <LetterFacts
          letterId={l.id}
          review={review}
          open={open}
          onPage={goTo}
        />
        <div className="min-w-0 space-y-6">
          <ConfirmCase letter={l} review={review} open={open} />
          <CaseSection letter={l} />
          {l.decisionPublishedAt && <DuplicateHint letter={l} />}
          <InternalReview letter={l} passage={passage} />
          <LetterRejectionPanel
            letterId={l.id}
            reads={l.letterType === 'rejection'}
            onChanged={refresh}
          />
          {l.case && l.caseType === 'drv_refund' && (
            <StaffTasksCard
              claimId={l.case.claimId}
              wrap={(body, action) => (
                <section className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="text-xs font-medium uppercase tracking-wide text-gray-500">
                      Staff tasks on this case
                    </h3>
                    {action}
                  </div>
                  {body}
                </section>
              )}
            />
          )}
          {can.verifyOnClaim && l.knownCase && (
            <p className="text-sm text-gray-700">
              The client uploaded this as the refund decision. Verify it on the
              claim; this letter closes with it.{' '}
              <Link
                href={`/claims/${l.knownCase.claimId}#payout`}
                className="font-medium text-brand-dark underline"
              >
                Open payout
              </Link>
            </p>
          )}
          <LetterActions letter={l} onChanged={refresh} />
          {can.nextStep && (
            // A corrected kind changes which step comes first.
            <NextStep key={l.letterType} letter={l} />
          )}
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
        </div>
      </div>
    </div>
  );
}

const HEADER_FACTS = {
  kind: 'Document',
  office: 'Office',
  deadline: 'Answer by',
  requests: 'Asked for',
} as const;

function Header({
  letter: l,
  review,
}: {
  letter: AdminLetter;
  review: LetterReview;
}) {
  const s = stateOf(l);
  const who = caseState(l, review);
  const ref = l.case ?? l.knownCase;
  const todo = openItems(l, review);
  return (
    <header className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="break-all text-lg font-semibold text-gray-900">
          {l.fileName}
        </h1>
        <StatusDot tone={s.tone}>{s.text}</StatusDot>
      </div>
      <p className="text-xs text-gray-500">
        {CHANNEL_LABELS[l.channel]} · received{' '}
        {formatDate(l.receivedDate ?? l.createdAt)} · uploaded{' '}
        {formatDate(l.createdAt, true)}
      </p>
      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-5">
        <div>
          <dt className="text-gray-500">Client</dt>
          <dd className="break-words font-medium text-gray-900">
            {ref ? caseLabel(ref) : 'Not known'}
          </dd>
          <dd className="mt-1 text-xs text-gray-600">
            <Pill tone={who === 'confirmed' ? 'good' : 'wait'}>
              {who === 'confirmed'
                ? 'Confirmed'
                : who === 'proposed'
                  ? 'Proposed'
                  : 'No case'}
            </Pill>{' '}
            {!l.case
              ? (MATCH_REASON_LABELS[l.matchReason] ?? l.matchReason)
              : l.matchMethod && l.matchMethod !== 'admin'
                ? `Matched by ${MATCH_REASON_LABELS[l.matchMethod]}`
                : 'Filed by ATLAES'}
          </dd>
        </div>
        {(Object.keys(HEADER_FACTS) as (keyof typeof HEADER_FACTS)[]).map(
          (field) => {
            const f = factOf(review, field);
            return (
              <div key={field}>
                <dt className="text-gray-500">{HEADER_FACTS[field]}</dt>
                <dd className="break-words font-medium text-gray-900">
                  {factText(field, currentValue(f), date)}
                </dd>
                {!f?.decided && (
                  <dd className="mt-1 text-xs text-gray-500">
                    Read by the platform, not confirmed
                  </dd>
                )}
              </div>
            );
          }
        )}
      </dl>
      {l.rejectionWording && (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          This letter contains rejection wording. Check what is refused.
        </p>
      )}
      {todo.length > 0 && (
        <div className="grid gap-4 rounded-md border border-gray-200 px-4 py-3 text-sm sm:grid-cols-2">
          <div>
            <h2 className="font-medium text-gray-900">Still open</h2>
            <ul className="mt-1 list-disc pl-5 text-gray-700">
              {todo.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </div>
          <div>
            <h2 className="font-medium text-gray-900">Suggested next steps</h2>
            <ul className="mt-1 list-disc pl-5 text-gray-700">
              {suggestedSteps(review).map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </header>
  );
}

function Panes({
  letter: l,
  review,
  page,
  onPage,
  onPassage,
}: {
  letter: AdminLetter;
  review: LetterReview;
  page: number;
  onPage: (page: number) => void;
  onPassage: (text: string) => void;
}) {
  const [pane, setPane] = useState<Pane>('both');
  const file = useQuery({
    queryKey: ['admin-letter-file', l.id, 'review'],
    queryFn: () => getLetterFile(l.id),
    staleTime: LINK_FRESH_MS,
    refetchInterval: LINK_FRESH_MS,
    gcTime: 0,
  });
  const link = file.data?.url;
  const { dataUpdatedAt, refetch } = file;
  // The link of the page on screen stays: a new one would load the file again
  // and lose the place. Another page gets a link that still works.
  const [shown, setShown] = useState<{ page: number; url: string } | null>(
    null
  );
  useEffect(() => {
    if (!link || shown?.page === page) return;
    if (isFreshLink(dataUpdatedAt, Date.now())) setShown({ page, url: link });
    else refetch();
  }, [link, dataUpdatedAt, page, shown, refetch]);
  const url = shown?.page === page ? shown.url : undefined;
  /** After a pause (sleeping computer) the link is first renewed. */
  const openOriginal = (e: MouseEvent) => {
    if (isFreshLink(dataUpdatedAt, Date.now())) return;
    e.preventDefault();
    const tab = window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    refetch().then(({ data, isError }) => {
      if (data?.url && !isError) tab?.location.replace(data.url);
      else tab?.close();
    });
  };
  const box = useRef<HTMLDivElement>(null);
  const mark = () => {
    const marked = selectedPassage(window.getSelection(), box.current);
    if (marked) onPassage(marked);
  };
  const count = review.pages.length;
  const current = review.pages[page - 1];
  const side = (key: 'original' | 'translation') =>
    pane === 'both' || pane === key;
  const frame = 'h-[75vh] w-full rounded border border-gray-200';
  const widen = (key: 'original' | 'translation') => (
    <Button
      size="sm"
      variant="ghost"
      onClick={() => setPane(togglePane(pane, key))}
    >
      {pane === key ? 'Show both' : 'Expand'}
    </Button>
  );
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <Button size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          Previous page
        </Button>
        <span aria-live="polite">
          Page {page} of {Math.max(1, count)}
        </span>
        <Button
          size="sm"
          disabled={page >= count}
          onClick={() => onPage(page + 1)}
        >
          Next page
        </Button>
        {link && (
          <a
            href={link}
            onClick={openOriginal}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-brand-dark hover:underline"
          >
            Open the original in a new tab
          </a>
        )}
      </div>
      <div className={`grid gap-4 ${pane === 'both' ? 'lg:grid-cols-2' : ''}`}>
        {/* Hidden, not removed: the place in the document stays. */}
        <section className={side('original') ? 'min-w-0' : 'hidden'}>
          <div className="mb-1 flex items-center justify-between">
            <h2 className="text-sm font-medium text-gray-900">
              German original
            </h2>
            {widen('original')}
          </div>
          {!url && !file.isError && (link || !file.data) ? (
            <Spinner />
          ) : !url ? (
            <div className="space-y-2 text-sm text-gray-500">
              <p>File preview unavailable</p>
              <Button size="sm" onClick={() => refetch()}>
                Try again
              </Button>
            </div>
          ) : l.fileType === 'application/pdf' ? (
            // A new frame per page: some viewers ignore a changed fragment.
            <iframe
              key={page}
              src={pdfPage(url, page)}
              title={`${l.fileName}, page ${page}`}
              className={frame}
            />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={url}
              alt={l.fileName}
              className={`${frame} object-contain`}
            />
          )}
        </section>
        <section className={side('translation') ? 'min-w-0' : 'hidden'}>
          <div className="mb-1 flex items-center justify-between">
            <h2 className="text-sm font-medium text-gray-900">
              English working translation
            </h2>
            {widen('translation')}
          </div>
          <div
            ref={box}
            onMouseUp={mark}
            onTouchEnd={mark}
            onKeyUp={mark}
            tabIndex={0}
            className={`${frame} overflow-auto whitespace-pre-wrap break-words p-4 text-sm leading-relaxed text-gray-900`}
          >
            {current?.translation ?? (
              <span className="text-gray-500">
                {current?.blank
                  ? 'No text was found on this page. Look at the scan: it can be blank, or too faint to read.'
                  : current && !current.readable
                    ? 'This page could not be read. Look at the original.'
                    : 'No translation of this page.'}
              </span>
            )}
          </div>
          {current && current.problems.length > 0 && (
            <ul className="mt-2 list-disc rounded-md bg-amber-50 py-2 pl-8 pr-3 text-sm text-amber-900">
              {current.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
        </section>
      </div>
      <p className="text-xs text-gray-500">
        Use the page buttons to move both sides together. Mark a passage of the
        translation, or of the German text under Technical details, to use it in
        an internal review.
      </p>
    </div>
  );
}

function OriginalCheck({
  letter: l,
  review,
  open,
}: {
  letter: AdminLetter;
  review: LetterReview;
  open: boolean;
}) {
  const qc = useQueryClient();
  const refresh = useRefreshLetters();
  const [note, setNote] = useState('');
  const done = (r: LetterReview) => {
    setNote('');
    qc.setQueryData(reviewKey(l.id), r);
    refresh();
    qc.invalidateQueries({ queryKey: ['staff-tasks'] });
  };
  const check = useMutation({
    mutationFn: (outcome: OriginalOutcome) =>
      checkOriginal(l.id, { outcome, note: note.trim() }),
    onSuccess: done,
  });
  const translate = useMutation({
    mutationFn: () => askForTranslation(l.id),
    onSuccess: done,
  });
  const n = originalNotice(review);
  // Not read at all: a person can say that they read it, rule or not.
  const unread =
    readAgainLater(review) ||
    (review.translation.status === 'failed' && !review.pages.length);
  const needed =
    open &&
    (!!l.reading?.original ||
      !!l.reading?.blankPages.length ||
      (unread && !review.original));
  const ready = note.trim().length >= 3 && !check.isPending;
  return (
    <section
      className={`space-y-3 rounded-md px-4 py-3 text-sm ${BANNER[n.tone]}`}
    >
      <p className="font-medium">{n.text}</p>
      {review.original && (
        <p>
          {review.original.by ?? 'Staff'},{' '}
          {formatDate(review.original.at, true)}
          {review.original.note ? `: ${review.original.note}` : ''}
        </p>
      )}
      {open && review.translation.mayRequest && (
        <Button
          size="sm"
          disabled={translate.isPending}
          onClick={() => translate.mutate()}
        >
          Translate this letter
        </Button>
      )}
      {needed && review.mayCheckOriginal && (
        <div className="max-w-xl space-y-2">
          <Field
            label="What the letter says, or what cannot be read"
            htmlFor="original-note"
          >
            <textarea
              id="original-note"
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className={inputClass}
            />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="primary"
              disabled={!ready}
              onClick={() => check.mutate('checked')}
            >
              I read the German original
            </Button>
            <Button
              size="sm"
              disabled={!ready}
              onClick={() => check.mutate('legible_copy')}
            >
              Not readable: a legible copy is needed
            </Button>
          </div>
        </div>
      )}
      {needed && !review.mayCheckOriginal && (
        <p>
          Managers and the German readers named under Settings can confirm it.
        </p>
      )}
      {(check.isError || translate.isError) && (
        <ErrorText
          error={check.error ?? translate.error}
          fallback="Could not save"
        />
      )}
    </section>
  );
}

/** Whose letter it is, apart from what kind of letter it is. */
function ConfirmCase({
  letter: l,
  review,
  open,
}: {
  letter: AdminLetter;
  review: LetterReview;
  open: boolean;
}) {
  const save = useDecideFact(l.id);
  if (!open || !l.case || caseState(l, review) !== 'proposed') return null;
  const claimId = l.case.claimId;
  return (
    <div className="space-y-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <p>
        The platform matched this letter to {caseLabel(l.case)}. Compare the
        name and the numbers with the letter.
      </p>
      <Button
        size="sm"
        disabled={save.isPending}
        onClick={() => save.mutate({ field: 'case', value: claimId })}
      >
        This is the right case
      </Button>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </div>
  );
}

function TechnicalDetails({
  letter: l,
  review,
  onPassage,
}: {
  letter: AdminLetter;
  review: LetterReview;
  onPassage: (text: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const mark = () => {
    const marked = selectedPassage(window.getSelection(), box.current);
    if (marked) onPassage(marked);
  };
  const t = review.translation;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-gray-600">
        Technical details
      </summary>
      <p className="mt-2 text-xs text-gray-600">
        Reading: {l.ocrStatus}
        {l.ocrError ? ` (${l.ocrError})` : ''}. Translation:{' '}
        {t.status ?? 'none'}, tries: {t.attempts}
        {t.error ? ` (${t.error})` : ''}. Recognised text of the German
        original:
      </p>
      <div
        ref={box}
        onMouseUp={mark}
        onTouchEnd={mark}
        onKeyUp={mark}
        tabIndex={0}
        className="mt-2 max-h-96 space-y-3 overflow-auto rounded bg-gray-50 p-3 text-xs text-gray-700"
      >
        {review.pages.map((p, i) => (
          <div key={i}>
            <p className="font-medium">
              {p.page ? `Page ${p.page}` : 'All pages'}
              {p.blank
                ? ' (no text found)'
                : p.readable
                  ? ''
                  : ' (not readable)'}
            </p>
            <pre className="whitespace-pre-wrap break-words">{p.original}</pre>
          </div>
        ))}
      </div>
    </details>
  );
}
