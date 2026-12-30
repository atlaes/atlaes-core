'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import {
  ADVICE_CHANNELS,
  askForReview,
  getInternalReviews,
  getReviewOptions,
  recordDecision,
  writeAnswer,
  type AdviceChannel,
  type InternalReview,
} from '@/lib/internal-reviews-api';
import {
  PASSAGE_MAX,
  askInput,
  chosenReviewer,
  decisionInput,
  reviewState,
  type AskForm,
  type DecisionForm,
} from '@/lib/internal-review-rules';
import type { TaskPerson } from '@/lib/staff-tasks-api';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

const nameOf = (p: TaskPerson | null) =>
  p ? (p.name ?? p.email) : 'Former staff member';
const todayBerlin = () =>
  new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });

function useRefresh() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: ['internal-reviews'] });
    // A question or an answer opens and closes tasks.
    queryClient.invalidateQueries({ queryKey: ['staff-tasks'] });
  };
}

/**
 * Claim page: questions to a manager with their answers, and advice from
 * outside the platform. Nothing here is sent to the client or the firm.
 */
export function InternalReviewsCard({
  claimId,
  wrap,
}: {
  claimId: string;
  wrap: (body: React.ReactNode, action?: React.ReactNode) => React.ReactNode;
}) {
  const reviews = useQuery({
    queryKey: ['internal-reviews', claimId],
    queryFn: () => getInternalReviews(claimId),
  });
  const [form, setForm] = useState<'ask' | 'decision' | null>(null);
  const close = () => setForm(null);

  return wrap(
    <div className="space-y-3">
      {form === 'ask' && (
        <AskReviewForm claimId={claimId} onClose={close} onSaved={close} />
      )}
      {form === 'decision' && (
        <DecisionFields claimId={claimId} onClose={close} />
      )}
      {reviews.isLoading ? (
        <Spinner />
      ) : !reviews.data ? (
        <ErrorText
          error={reviews.error}
          fallback="Could not load the internal reviews"
        />
      ) : reviews.data.length ? (
        <ul className="divide-y divide-gray-100">
          {reviews.data.map((r) => (
            <ReviewRow key={r.id} review={r} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-gray-500">
          No internal reviews. Clients and the law firm never see this section.
        </p>
      )}
    </div>,
    !form && (
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" onClick={() => setForm('ask')}>
          <Plus className="h-3.5 w-3.5" />
          Request internal review
        </Button>
        <Button size="sm" onClick={() => setForm('decision')}>
          Record internal decision
        </Button>
      </div>
    )
  );
}

function ReviewRow({ review: r }: { review: InternalReview }) {
  const refresh = useRefresh();
  const [writing, setWriting] = useState(false);
  const [draft, setDraft] = useState('');
  const kind = r.state === 'open' ? 'answer' : 'corrections';
  const save = useMutation({
    mutationFn: () => writeAnswer(r.id, kind, draft.trim()),
    onSuccess: () => {
      setWriting(false);
      setDraft('');
      refresh();
    },
  });
  const state = reviewState(r, formatDate);
  const id = `review-${r.id}`;
  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <p className="min-w-0 text-xs text-gray-500">
          {r.advice
            ? `Advice from ${r.advice.from}, ${formatDate(r.advice.on)} (${ADVICE_CHANNELS[r.advice.channel]}). Recorded by ${nameOf(r.requestedBy)} on ${formatDate(r.createdAt, true)}`
            : `${nameOf(r.requestedBy)} asked ${r.reviewer ? nameOf(r.reviewer) : 'the managers'} on ${formatDate(r.createdAt, true)}`}
          {r.letter ? ` · DRV letter ${r.letter.fileName}` : ''}
        </p>
        <StatusDot tone={state.tone}>{state.text}</StatusDot>
      </div>
      {r.question && (
        <p className="whitespace-pre-wrap break-words text-sm font-medium text-gray-900">
          {r.question}
        </p>
      )}
      {r.passage && (
        <blockquote className="max-h-60 overflow-auto whitespace-pre-wrap break-words border-l-2 border-gray-300 pl-3 text-sm text-gray-700">
          {r.passage}
        </blockquote>
      )}
      {r.answers.map((a, i) => (
        <div key={a.id} className="rounded-md bg-gray-50 px-3 py-2">
          <p className="text-xs text-gray-500">
            {i > 0 ? 'Correction' : r.advice ? 'Decision' : 'Answer'} ·{' '}
            {nameOf(a.by)} · {formatDate(a.at, true)}
          </p>
          <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-gray-900">
            {a.text}
          </p>
        </div>
      ))}
      {!writing && (r.allowed.answer || r.allowed.correct) && (
        <Button
          size="sm"
          variant={r.allowed.answer ? 'primary' : 'ghost'}
          onClick={() => setWriting(true)}
        >
          {r.allowed.answer ? 'Answer' : 'Add correction'}
        </Button>
      )}
      {writing && (
        <form
          className="space-y-3 rounded-md border border-gray-200 bg-white p-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <Field
            label={kind === 'answer' ? 'Answer' : 'Correction'}
            htmlFor={id}
            hint={
              kind === 'answer'
                ? 'Kept with the question. It cannot be changed afterwards, only corrected by a further entry. Nothing is sent to the client.'
                : 'Added below; the earlier text stays.'
            }
          >
            <textarea
              id={id}
              rows={4}
              required
              maxLength={10000}
              className={inputClass}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
          </Field>
          <FormButtons
            label={kind === 'answer' ? 'Save answer' : 'Save correction'}
            pending={save.isPending}
            disabled={!draft.trim()}
            onClose={() => setWriting(false)}
          />
          {save.isError && (
            <ErrorText error={save.error} fallback="Could not save" />
          )}
        </form>
      )}
    </li>
  );
}

function FormButtons({
  label,
  pending,
  disabled,
  onClose,
}: {
  label: string;
  pending: boolean;
  disabled: boolean;
  onClose: () => void;
}) {
  return (
    <div className="flex gap-2">
      <Button variant="primary" type="submit" disabled={pending || disabled}>
        {pending ? 'Saving…' : label}
      </Button>
      <Button variant="ghost" type="button" onClick={onClose}>
        Cancel
      </Button>
    </div>
  );
}

/** Also on the DRV letters page, with the marked passage of the letter. */
export function AskReviewForm({
  claimId,
  letterId = null,
  passage = '',
  onClose,
  onSaved,
}: {
  claimId: string;
  letterId?: string | null;
  /** Marked in the letter; a new marking replaces the text in the form. */
  passage?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const refresh = useRefresh();
  // One id per opened form: a second click cannot ask twice.
  const [requestId] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState<AskForm>({
    question: '',
    passage,
    reviewerId: null,
  });
  const [marked, setMarked] = useState(passage);
  if (passage !== marked) {
    setMarked(passage);
    setForm((f) => ({ ...f, passage }));
  }
  const set = (patch: Partial<AskForm>) => setForm((f) => ({ ...f, ...patch }));
  const options = useQuery({
    queryKey: ['internal-review-options'],
    queryFn: getReviewOptions,
  });
  const standard = options.data?.defaultReviewerId ?? null;
  const reviewer = chosenReviewer(form, standard);
  const save = useMutation({
    mutationFn: () =>
      askForReview(claimId, askInput(form, standard, letterId, requestId)),
    onSuccess: () => {
      refresh();
      onSaved();
    },
  });
  const id = (field: string) => `ask-${letterId ?? claimId}-${field}`;
  return (
    <form
      className="space-y-3 rounded-md border border-gray-200 bg-white p-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <Field label="Who should answer" htmlFor={id('reviewer')}>
        <select
          id={id('reviewer')}
          required
          className={inputClass}
          value={reviewer}
          disabled={!options.data}
          onChange={(e) => set({ reviewerId: e.target.value })}
        >
          <option value="">Choose a manager</option>
          {options.data?.reviewers.map((p) => (
            <option key={p.id} value={p.id}>
              {nameOf(p)}
            </option>
          ))}
        </select>
      </Field>
      {options.isError && (
        <ErrorText error={options.error} fallback="Could not load the staff" />
      )}
      <Field label="Question" htmlFor={id('question')}>
        <textarea
          id={id('question')}
          rows={3}
          required
          maxLength={5000}
          className={inputClass}
          value={form.question}
          onChange={(e) => set({ question: e.target.value })}
        />
      </Field>
      <Field
        label="Supporting passage (optional)"
        htmlFor={id('passage')}
        hint={
          letterId
            ? 'Mark text under “Recognised text”, or type the passage from the letter.'
            : undefined
        }
      >
        <textarea
          id={id('passage')}
          rows={3}
          maxLength={PASSAGE_MAX}
          className={inputClass}
          value={form.passage}
          onChange={(e) => set({ passage: e.target.value })}
        />
      </Field>
      <p className="text-xs text-gray-500">
        Creates a task for the manager. Nothing is sent to the client or the law
        firm, and deadlines and open tasks stay as they are.
      </p>
      <FormButtons
        label="Request internal review"
        pending={save.isPending}
        disabled={!form.question.trim() || !reviewer}
        onClose={onClose}
      />
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save the question" />
      )}
    </form>
  );
}

function DecisionFields({
  claimId,
  onClose,
}: {
  claimId: string;
  onClose: () => void;
}) {
  const refresh = useRefresh();
  const [requestId] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState<DecisionForm>({
    decision: '',
    adviceFrom: '',
    adviceOn: todayBerlin(),
    adviceChannel: 'phone',
    question: '',
    passage: '',
  });
  const set = (patch: Partial<DecisionForm>) =>
    setForm((f) => ({ ...f, ...patch }));
  const save = useMutation({
    mutationFn: () => recordDecision(claimId, decisionInput(form, requestId)),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  return (
    <form
      className="space-y-3 rounded-md border border-gray-200 bg-white p-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Advice from" htmlFor="decision-from">
          <input
            id="decision-from"
            required
            maxLength={200}
            className={inputClass}
            value={form.adviceFrom}
            onChange={(e) => set({ adviceFrom: e.target.value })}
          />
        </Field>
        <Field label="On" htmlFor="decision-on">
          <input
            id="decision-on"
            type="date"
            required
            max={todayBerlin()}
            className={inputClass}
            value={form.adviceOn}
            onChange={(e) => set({ adviceOn: e.target.value })}
          />
        </Field>
        <Field label="How" htmlFor="decision-channel">
          <select
            id="decision-channel"
            className={inputClass}
            value={form.adviceChannel}
            onChange={(e) =>
              set({ adviceChannel: e.target.value as AdviceChannel })
            }
          >
            {Object.entries(ADVICE_CHANNELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="What was decided" htmlFor="decision-text">
        <textarea
          id="decision-text"
          rows={3}
          required
          maxLength={10000}
          className={inputClass}
          value={form.decision}
          onChange={(e) => set({ decision: e.target.value })}
        />
      </Field>
      <Field label="Question (optional)" htmlFor="decision-question">
        <textarea
          id="decision-question"
          rows={2}
          maxLength={5000}
          className={inputClass}
          value={form.question}
          onChange={(e) => set({ question: e.target.value })}
        />
      </Field>
      <Field label="Supporting passage (optional)" htmlFor="decision-passage">
        <textarea
          id="decision-passage"
          rows={2}
          maxLength={PASSAGE_MAX}
          className={inputClass}
          value={form.passage}
          onChange={(e) => set({ passage: e.target.value })}
        />
      </Field>
      <FormButtons
        label="Record internal decision"
        pending={save.isPending}
        disabled={
          !form.decision.trim() || !form.adviceFrom.trim() || !form.adviceOn
        }
        onClose={onClose}
      />
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save the decision" />
      )}
    </form>
  );
}
