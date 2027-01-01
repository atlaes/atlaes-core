'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { completeReviewTask, setReviewer, type ClientUpdateTask } from '@/lib/client-emails-api';
import { offeredRole, REVIEWER_ROLES, reviewMissing, type ReviewForm } from '@/lib/client-update-rules';
import { DiscardDraft } from '@/components/ClientUpdateTools';
import { getClaimTasks, getTaskAssignees, type TaskPerson } from '@/lib/staff-tasks-api';
import { Button, ErrorText, Field, Spinner, formatDate, inputClass } from '@/components/ui';

const EMPTY: ReviewForm = { reviewerId: '', reviewerRole: '', reviewerName: '', reason: '' };

/** Managers, and who the case names already. */
function useReviewer(reviewerName: string | null, reviewerRole: string | null, ownerId?: string | null) {
  const people = useQuery({
    queryKey: ['staff-task-assignees', 'senior_review'],
    queryFn: () => getTaskAssignees('senior_review'),
  });
  const [typed, setTyped] = useState<Partial<ReviewForm>>({});
  const onFile = people.data?.find((p) => (ownerId ? p.id === ownerId : !!p.name && p.name === reviewerName));
  const form: ReviewForm = {
    ...EMPTY,
    reviewerId: onFile?.id ?? '',
    reviewerRole: offeredRole(reviewerRole),
    ...typed,
  };
  return { people, form, set: (patch: Partial<ReviewForm>) => setTyped((t) => ({ ...t, ...patch })) };
}

function ReviewerFields({
  idPrefix,
  people,
  form,
  set,
}: {
  idPrefix: string;
  people: TaskPerson[];
  form: ReviewForm;
  set: (patch: Partial<ReviewForm>) => void;
}) {
  const person = people.find((p) => p.id === form.reviewerId);
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Reviewed by" htmlFor={`${idPrefix}-person`}>
        <select id={`${idPrefix}-person`} value={form.reviewerId} onChange={(e) => set({ reviewerId: e.target.value })} className={inputClass}>
          <option value="">Choose a manager</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>{p.name ?? p.email}</option>
          ))}
        </select>
      </Field>
      <Field label="Role named to the client" htmlFor={`${idPrefix}-role`}>
        <select id={`${idPrefix}-role`} value={form.reviewerRole} onChange={(e) => set({ reviewerRole: e.target.value })} className={inputClass}>
          <option value="">Choose a role</option>
          {REVIEWER_ROLES.map((r) => (
            <option key={r} value={r}>{r.charAt(0).toUpperCase() + r.slice(1)}</option>
          ))}
        </select>
      </Field>
      {person && !person.name && (
        <Field label="Name the client will read" htmlFor={`${idPrefix}-name`} hint="This staff account has no name yet.">
          <input id={`${idPrefix}-name`} value={form.reviewerName} onChange={(e) => set({ reviewerName: e.target.value })} maxLength={100} className={inputClass} />
        </Field>
      )}
    </div>
  );
}

/** Six months without a decision: who reviewed, why, and what comes next. */
export function SeniorReviewForm({
  task,
  reviewerName,
  reviewerRole,
  decided,
  onChanged,
}: {
  task: ClientUpdateTask;
  reviewerName: string | null;
  reviewerRole: string | null;
  /** A decision is on file: nothing is left to tell the client. */
  decided: boolean;
  onChanged: () => void;
}) {
  // The person the review was given to is suggested as the reviewer.
  const assigned = useQuery({
    queryKey: ['staff-tasks', 'senior-review-owner', task.id],
    queryFn: async () =>
      (await getClaimTasks(task.claimId)).tasks.find((t) => t.source?.id === task.id)?.owner?.id ?? null,
  });
  const { people, form, set } = useReviewer(reviewerName, reviewerRole, assigned.data);
  const [complaintFiled, setComplaintFiled] = useState(false);
  const [clientText, setClientText] = useState('');
  const done = useMutation({
    mutationFn: () =>
      completeReviewTask(task.id, {
        reviewerId: form.reviewerId,
        reviewerRole: form.reviewerRole,
        reviewerName: form.reviewerName.trim() || null,
        reason: form.reason.trim(),
        complaintFiled,
        clientText: complaintFiled ? null : clientText.trim() || null,
      }),
    onSuccess: onChanged,
  });
  if (people.isLoading) return <li><Spinner /></li>;
  if (!people.data) return <li><ErrorText error={people.error} fallback="Could not load the managers" /></li>;
  const missing = reviewMissing(form, people.data);
  return (
    <li className="space-y-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm">
      <p className="font-medium text-amber-900">Six-month review, due {formatDate(task.dueDate)}</p>
      <p className="text-amber-900">
        {decided
          ? 'A decision has arrived since. A manager can record the review or close it; no e-mail is drafted.'
          : 'There is no decision after six months. A manager checks the case and the follow-up so far and decides the next step.'}
      </p>
      <ReviewerFields idPrefix={`review-${task.id}`} people={people.data} form={form} set={set} />
      <Field label="Reason (only for the team)" htmlFor={`review-reason-${task.id}`}>
        <textarea id={`review-reason-${task.id}`} value={form.reason} onChange={(e) => set({ reason: e.target.value })} rows={2} maxLength={5000} className={inputClass} />
      </Field>
      <label className="flex items-center gap-2 text-gray-800">
        <input type="checkbox" checked={complaintFiled} onChange={(e) => setComplaintFiled(e.target.checked)} />
        A complaint was sent to the office and is in the contact log
      </label>
      {!complaintFiled && !decided && (
        <Field
          label="Outcome for the client (optional now)"
          htmlFor={`review-outcome-${task.id}`}
          hint="Known reason for the delay, or that it is still unclear. The agreed next step, who takes it and by what date. It goes into the draft, which you can still edit."
        >
          <textarea id={`review-outcome-${task.id}`} value={clientText} onChange={(e) => setClientText(e.target.value)} rows={3} maxLength={5000} className={inputClass} />
        </Field>
      )}
      <Button size="sm" disabled={!!missing || done.isPending} onClick={() => done.mutate()}>
        {done.isPending ? 'Saving…' : decided ? 'Finish review' : 'Finish review and draft the e-mail'}
      </Button>
      {decided && <DiscardDraft task={task} label="Close without a review" onChanged={onChanged} />}
      {missing && <p className="text-xs text-gray-600">{missing}</p>}
      {done.isError && <ErrorText error={done.error} fallback="Could not save the review" />}
    </li>
  );
}

/** The reviewer named in an open M5 or M6B draft. */
export function DraftReviewer({
  task,
  reviewerName,
  reviewerRole,
  disabled,
  onChanged,
}: {
  task: ClientUpdateTask;
  reviewerName: string | null;
  reviewerRole: string | null;
  /** Unsaved text: it would be lost. */
  disabled: boolean;
  onChanged: () => void;
}) {
  const { people, form, set } = useReviewer(reviewerName, reviewerRole);
  const save = useMutation({
    mutationFn: () =>
      setReviewer(task.claimId, {
        reviewerId: form.reviewerId,
        reviewerRole: form.reviewerRole,
        reviewerName: form.reviewerName.trim() || null,
      }),
    onSuccess: onChanged,
  });
  if (!people.data) return people.isError ? <ErrorText error={people.error} fallback="Could not load the managers" /> : null;
  return (
    <div className="space-y-2">
      <ReviewerFields idPrefix={`draft-reviewer-${task.id}`} people={people.data} form={form} set={set} />
      <Button size="sm" disabled={disabled || !!reviewMissing(form, people.data, false) || save.isPending} onClick={() => save.mutate()}>
        {save.isPending ? 'Saving…' : 'Put this reviewer in the draft'}
      </Button>
      {disabled && <p className="text-xs text-gray-600">Save the draft first.</p>}
      {save.isError && <ErrorText error={save.error} fallback="Could not save the reviewer" />}
    </div>
  );
}
