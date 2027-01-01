'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AskFields } from '@/components/ClientRequestsCard';
import {
  deadlineHint,
  ACTION_GROUPS,
  choiceOf,
  emptyDraft,
  forwardLink,
  processLink,
  requestLink,
  mayReopen,
  newAction,
  reviewHint,
  settledElsewhere,
  deadlineNotices,
  suggestedActions,
  type ActionDraft,
} from '@/lib/letter-action-rules';
import {
  actionsKey,
  addAction,
  changeAction,
  finishReview,
  getLetterActions,
  linkLetter,
  recordOffice,
  reopenAction,
  settleAction,
  type ActionKind,
  type LetterAction,
  type LetterActionList,
  type LinkRole,
} from '@/lib/letter-actions-api';
import { getClientRequests } from '@/lib/client-requests-api';
import { childRaisingLink } from '@/lib/child-raising-rules';
import { getLetterReview, reviewKey } from '@/lib/letter-review-api';
import { PERSON_LABELS } from '@/lib/letter-review-rules';
import type { AdminLetter } from '@/lib/letters-api';
import { getTaskAssignees } from '@/lib/staff-tasks-api';
import {
  Button,
  ErrorText,
  Field,
  Pill,
  formatDate,
  inputClass,
} from '@/components/ui';

/**
 * The actions of a DRV letter: each with its own owner, date and result.
 * The letter closes with the last required one. Nothing for a letter that
 * keeps the single next step.
 */

const personLabel = (p: string) =>
  (PERSON_LABELS as Record<string, string>)[p] ?? p;
const today = () => new Date().toISOString().slice(0, 10);

export function LetterActions({
  letter: l,
  onChanged,
}: {
  letter: AdminLetter;
  onChanged: () => void;
}) {
  const qc = useQueryClient();
  const [adding, setAdding] = useState<ActionKind | null>(null);
  const [draft, setDraft] = useState<ActionDraft | null>(null);
  const [linking, setLinking] = useState(false);
  const [message, setMessage] = useState('');
  const query = useQuery({
    queryKey: actionsKey(l.id),
    queryFn: () => getLetterActions(l.id),
    enabled: !!l.case,
  });
  const open = l.nextStepStatus === 'pending' && l.status !== 'outside';
  const review = useQuery({
    queryKey: reviewKey(l.id),
    queryFn: () => getLetterReview(l.id),
    enabled: open && !!query.data?.applicable,
  });
  const list = query.data;
  const saved = (next?: LetterActionList) => {
    if (next) qc.setQueryData(actionsKey(l.id), next);
    else qc.invalidateQueries({ queryKey: actionsKey(l.id) });
    onChanged();
  };
  const close = () => {
    setAdding(null);
    setDraft(null);
  };
  if (query.isError)
    return (
      <ErrorText error={query.error} fallback="Could not load the actions" />
    );
  if (!list?.applicable || (!open && !list.actions.length)) return null;

  const suggestions = open
    ? suggestedActions(review.data?.facts ?? [], personLabel, list.actions)
    : [];
  const form = adding && choiceOf(adding)?.form;
  return (
    <section className="space-y-3">
      <h3 className="text-xs font-medium uppercase tracking-wide text-gray-500">
        Actions
      </h3>
      {list.review && (
        <p className="text-sm text-gray-600">
          Review finished {list.review.by ? `by ${list.review.by} ` : ''}
          {formatDate(list.review.at, true)}: {list.review.note}
        </p>
      )}
      {list.actions.length > 0 && (
        <ul className="divide-y divide-gray-100 rounded-md border border-gray-200">
          {list.actions.map((a) => (
            <ActionRow
              key={a.id}
              letter={l}
              action={a}
              open={open}
              onSaved={saved}
            />
          ))}
        </ul>
      )}
      {message && <p className="text-sm text-gray-700">{message}</p>}
      {open && !adding && !linking && (
        <>
          {suggestions.length > 0 && (
            <div className="text-sm">
              <p className="text-gray-600">
                Read in the letter, not added yet:
              </p>
              <ul className="mt-1 space-y-1">
                {suggestions.map((s) => (
                  <li
                    key={s.title}
                    className="flex flex-wrap items-center gap-2"
                  >
                    <span>
                      {s.title}
                      {s.required ? '' : ' · optional'}
                    </span>
                    <Button
                      size="sm"
                      onClick={() => {
                        setDraft(s);
                        setAdding(s.kind);
                      }}
                    >
                      Add
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <Field label="Add an action" htmlFor={`add-${l.id}`}>
            <select
              id={`add-${l.id}`}
              value=""
              onChange={(e) => {
                setMessage('');
                setAdding(e.target.value as ActionKind);
              }}
              className={inputClass}
            >
              <option value="">Choose…</option>
              {ACTION_GROUPS.map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.choices.map((c) => (
                    <option key={c.kind} value={c.kind}>
                      {c.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </Field>
        </>
      )}
      {open && form === 'here' && (
        <AddForm
          key={adding}
          letterId={l.id}
          start={draft ?? emptyDraft(adding!)}
          onClose={close}
          onSaved={(next) => {
            close();
            saved(next);
          }}
        />
      )}
      {open && form === 'office' && (
        <OfficeForm
          letterId={l.id}
          list={list}
          onClose={close}
          onSaved={(next) => {
            close();
            setMessage(
              next.transfer?.current === false
                ? `Recorded. A later transfer is known, so the claim stays with ${next.transfer.office}.`
                : 'Recorded. No e-mail was sent.'
            );
            saved(next);
          }}
        />
      )}
      {open && form === 'request' && l.case && (
        <AskForLetter
          claimId={l.case.claimId}
          letterId={l.id}
          kind={adding!}
          onClose={close}
          onSaved={(text) => {
            close();
            setMessage(text);
            saved();
          }}
        />
      )}
      {!adding && list.others.length > 0 && (
        <LinkForm
          letterId={l.id}
          others={list.others}
          letterDate={list.letterDate}
          reminders={open}
          opened={linking}
          onOpen={setLinking}
          onSaved={(next) => {
            setLinking(false);
            saved(next);
          }}
        />
      )}
      {open &&
        !adding &&
        !linking &&
        list.actions.length > 0 &&
        !list.review && <ReviewForm letter={l} list={list} onSaved={saved} />}
    </section>
  );
}

function Buttons({
  label,
  ready,
  pending,
  error,
  onSave,
  onClose,
}: {
  label: string;
  ready: boolean;
  pending: boolean;
  error: unknown;
  onSave: () => void;
  onClose?: () => void;
}) {
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="primary"
          disabled={!ready || pending}
          onClick={onSave}
        >
          {pending ? 'Working…' : label}
        </Button>
        {onClose && (
          <Button size="sm" onClick={onClose}>
            Cancel
          </Button>
        )}
      </div>
      {!!error && <ErrorText error={error} fallback="Could not save" />}
    </>
  );
}

function Text({
  id,
  label,
  value,
  onChange,
  type = 'text',
  hint,
  min,
  max,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: 'text' | 'date';
  hint?: string;
  min?: string;
  max?: string;
}) {
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <input
        id={id}
        type={type}
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={inputClass}
      />
    </Field>
  );
}

const Box = ({ children }: { children: ReactNode }) => (
  <div className="space-y-3 rounded-md border border-gray-200 bg-gray-50 p-3">
    {children}
  </div>
);

function OwnerSelect({
  id,
  value,
  empty,
  onChange,
}: {
  id: string;
  value: string;
  empty: string;
  onChange: (v: string) => void;
}) {
  const people = useQuery({
    queryKey: ['staff-task-assignees', 'letter_action'],
    queryFn: () => getTaskAssignees('letter_action'),
  });
  return (
    <Field label="Who does it" htmlFor={id}>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={inputClass}
      >
        <option value="">{empty}</option>
        {(people.data ?? []).map((p) => (
          <option key={p.id} value={p.id}>
            {p.name ?? p.email}
          </option>
        ))}
      </select>
    </Field>
  );
}

function AddForm({
  letterId,
  start,
  onClose,
  onSaved,
}: {
  letterId: string;
  start: ActionDraft;
  onClose: () => void;
  onSaved: (next: LetterActionList) => void;
}) {
  // One id for this form: pressed twice, it is still one action.
  const [id] = useState(() => crypto.randomUUID());
  const [d, setD] = useState(start);
  const set = (patch: Partial<ActionDraft>) =>
    setD((v) => ({ ...v, ...patch }));
  const input = newAction(d, id);
  const save = useMutation({
    mutationFn: () => addAction(letterId, input!),
    onSuccess: onSaved,
  });
  const choice = choiceOf(d.kind)!;
  const record = d.kind === 'no_action';
  return (
    <Box>
      <p className="text-sm font-medium text-gray-900">{choice.label}</p>
      {choice.hint && <p className="text-sm text-gray-600">{choice.hint}</p>}
      <Text
        id={`title-${id}`}
        label={record ? 'About' : 'What has to be done'}
        hint={`Without a text: “${choice.label}”.`}
        value={d.title}
        onChange={(title) => set({ title })}
      />
      {record ? (
        <Text
          id={`why-${id}`}
          label="Why nothing has to be done (required)"
          value={d.outcome}
          onChange={(outcome) => set({ outcome })}
        />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="For whom" htmlFor={`person-${id}`}>
              <select
                id={`person-${id}`}
                value={d.person}
                onChange={(e) => set({ person: e.target.value })}
                className={inputClass}
              >
                <option value="">Not said</option>
                {Object.entries(PERSON_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Text
              id={`period-${id}`}
              label="Period"
              value={d.period}
              onChange={(period) => set({ period })}
            />
            <Text
              id={`office-date-${id}`}
              label="Date of the office"
              type="date"
              value={d.officeDeadline}
              onChange={(officeDeadline) => set({ officeDeadline })}
            />
            <Text
              id={`due-${id}`}
              label={
                d.kind === 'follow_up' ? 'Follow-up date (required)' : 'Due'
              }
              type="date"
              min={today()}
              hint="Without a date the target for these tasks counts."
              value={d.dueDate}
              onChange={(dueDate) => set({ dueDate })}
            />
            <OwnerSelect
              id={`owner-${id}`}
              value={d.ownerId}
              empty="As set for these tasks"
              onChange={(ownerId) => set({ ownerId })}
            />
          </div>
          <Field label="Instructions" htmlFor={`how-${id}`}>
            <textarea
              id={`how-${id}`}
              rows={2}
              value={d.instructions}
              onChange={(e) => set({ instructions: e.target.value })}
              className={inputClass}
            />
          </Field>
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input
              type="checkbox"
              checked={d.required}
              onChange={(e) => set({ required: e.target.checked })}
            />
            Required: the letter stays open until this is settled
          </label>
        </>
      )}
      <Buttons
        label="Add action"
        ready={!!input}
        pending={save.isPending}
        error={save.error}
        onSave={() => save.mutate()}
        onClose={onClose}
      />
    </Box>
  );
}

function AskForLetter({
  claimId,
  letterId,
  kind,
  onClose,
  onSaved,
}: {
  claimId: string;
  letterId: string;
  kind: ActionKind;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { data, error } = useQuery({
    queryKey: ['client-requests', claimId],
    queryFn: () => getClientRequests(claimId),
  });
  if (error)
    return <ErrorText error={error} fallback="Could not load the claim" />;
  if (!data) return <p className="text-sm text-gray-500">Loading…</p>;
  return (
    <Box>
      <p className="text-sm font-medium text-gray-900">
        {choiceOf(kind)!.label}
      </p>
      <p className="text-sm text-gray-600">
        Each item becomes an action of its own. It is settled when you accept or
        close the request on the{' '}
        <Link href={`/claims/${claimId}#client-requests`} className="underline">
          claim
        </Link>
        .
      </p>
      <AskFields
        claimId={claimId}
        letterId={letterId}
        letterAction={kind}
        roles={data.documentRoles}
        onClose={onClose}
        onSaved={onSaved}
      />
    </Box>
  );
}

function OfficeForm({
  letterId,
  list,
  onClose,
  onSaved,
}: {
  letterId: string;
  list: LetterActionList;
  onClose: () => void;
  onSaved: (next: LetterActionList) => void;
}) {
  const [office, setOffice] = useState('');
  const [eventDate, setEventDate] = useState('');
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: () =>
      recordOffice(letterId, { office, eventDate, note: note.trim() || null }),
    onSuccess: onSaved,
  });
  return (
    <Box>
      <p className="text-sm text-gray-600">
        On the claim now: {list.claimOffice ?? 'no office'}. Only for a real
        transfer to another office. The date of the letter decides, not the
        order of the scans. The filing date, planned calls and dates promised to
        the client stay. If the letter mentions originals, add an action for
        them.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="New office" htmlFor={`office-${letterId}`}>
          <select
            id={`office-${letterId}`}
            value={office}
            onChange={(e) => setOffice(e.target.value)}
            className={inputClass}
          >
            <option value="">Choose…</option>
            {list.offices.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        </Field>
        <Text
          id={`moved-${letterId}`}
          label="Date of the letter"
          type="date"
          max={today()}
          value={eventDate}
          onChange={setEventDate}
        />
      </div>
      <Text
        id={`office-note-${letterId}`}
        label="Note"
        value={note}
        onChange={setNote}
      />
      <Buttons
        label="Record the transfer"
        ready={!!office && !!eventDate}
        pending={save.isPending}
        error={save.error}
        onSave={() => save.mutate()}
        onClose={onClose}
      />
    </Box>
  );
}

function LinkForm({
  letterId,
  others,
  letterDate: known,
  reminders,
  opened,
  onOpen,
  onSaved,
}: {
  letterId: string;
  others: LetterAction[];
  letterDate: string | null;
  /** A finished letter can only be linked as the original. */
  reminders: boolean;
  opened: boolean;
  onOpen: (open: boolean) => void;
  onSaved: (next: LetterActionList) => void;
}) {
  const [actionId, setActionId] = useState('');
  const [role, setRole] = useState<LinkRole>(
    reminders ? 'reminder' : 'original'
  );
  const [deadline, setDeadline] = useState('');
  const [letterDate, setLetterDate] = useState(known ?? '');
  const [urgent, setUrgent] = useState(false);
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: () =>
      linkLetter(letterId, {
        actionId,
        role,
        deadline: deadline || null,
        letterDate: letterDate || null,
        urgent: role === 'reminder' && urgent,
        note: note.trim() || null,
      }),
    onSuccess: onSaved,
  });
  const linked = others.filter((a) =>
    a.links.some((x) => x.letterId === letterId)
  );
  return (
    <div className="space-y-2 text-sm">
      {linked.map((a) => (
        <p key={a.id} className="text-gray-700">
          Linked to “{a.title}” of{' '}
          <Link href={`/letters/${a.letterId}`} className="underline">
            {a.letterFileName}
          </Link>
        </p>
      ))}
      {!opened ? (
        <Button size="sm" onClick={() => onOpen(true)}>
          Link to an action of another letter
        </Button>
      ) : (
        <Box>
          <p className="text-gray-600">
            For a reminder, or for the first letter found after its reminder. No
            second task is made. If the first request is missing, add the action
            on this letter instead.
          </p>
          <Field label="Action" htmlFor={`link-${letterId}`}>
            <select
              id={`link-${letterId}`}
              value={actionId}
              onChange={(e) => setActionId(e.target.value)}
              className={inputClass}
            >
              <option value="">Choose…</option>
              {others
                .filter((a) => !linked.includes(a))
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.title} · {a.letterFileName}
                    {a.status === 'open' ? '' : ' · settled'}
                  </option>
                ))}
            </select>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="This letter is" htmlFor={`role-${letterId}`}>
              <select
                id={`role-${letterId}`}
                value={role}
                onChange={(e) => setRole(e.target.value as LinkRole)}
                className={inputClass}
              >
                {reminders && (
                  <option value="reminder">The reminder (Erinnerung)</option>
                )}
                <option value="original">The first letter</option>
              </select>
            </Field>
            <Text
              id={`link-date-${letterId}`}
              label="Answer by (the date it gives)"
              type="date"
              value={deadline}
              onChange={setDeadline}
            />
            <Text
              id={`letter-date-${letterId}`}
              label="Date on the letter"
              type="date"
              hint="Of several letters, the one with the newest date counts; with the same date, the earlier deadline."
              value={letterDate}
              onChange={setLetterDate}
            />
          </div>
          {role === 'reminder' && (
            <label className="flex items-center gap-2 text-gray-700">
              <input
                type="checkbox"
                checked={urgent}
                onChange={(e) => setUrgent(e.target.checked)}
              />
              Mark the task as urgent
            </label>
          )}
          <Text
            id={`link-note-${letterId}`}
            label="Note"
            value={note}
            onChange={setNote}
          />
          <Buttons
            label="Link the letter"
            ready={!!actionId}
            pending={save.isPending}
            error={save.error}
            onSave={() => save.mutate()}
            onClose={() => onOpen(false)}
          />
        </Box>
      )}
    </div>
  );
}

function ReviewForm({
  letter: l,
  list,
  onSaved,
}: {
  letter: AdminLetter;
  list: LetterActionList;
  onSaved: (next: LetterActionList) => void;
}) {
  const [note, setNote] = useState('');
  const [blank, setBlank] = useState<number[]>([]);
  const pages = l.reading?.blankPages ?? [];
  const save = useMutation({
    mutationFn: () =>
      finishReview(l.id, { note: note.trim(), blankPages: blank }),
    onSuccess: onSaved,
  });
  return (
    <Box>
      <p className="text-sm text-gray-600">{reviewHint(list.counts)}</p>
      <Text
        id={`review-${l.id}`}
        label="Note on the review (required)"
        value={note}
        onChange={setNote}
      />
      {pages.map((page) => (
        <label
          key={page}
          className="flex items-center gap-2 text-sm text-gray-800"
        >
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
          No text was found on page {page}. I looked at the scan: it is blank
        </label>
      ))}
      <Buttons
        label="Review finished"
        ready={!!note.trim() && pages.every((p) => blank.includes(p))}
        pending={save.isPending}
        error={save.error}
        onSave={() => save.mutate()}
      />
    </Box>
  );
}

const STATUS = {
  open: { tone: 'info', text: 'Open' },
  done: { tone: 'good', text: 'Done' },
  not_needed: { tone: 'neutral', text: 'Not needed' },
} as const;
const EVENTS: Record<string, string> = {
  added: 'Added',
  changed: 'Changed',
  done: 'Done',
  not_needed: 'Not needed',
  reopened: 'Opened again',
  moved: 'Moved with the letter',
  corrected: 'Office’s date in a letter changed',
  unlinked: 'Link removed: the letter belongs to another claim',
  reminder: 'Reminder linked',
  original: 'First letter linked',
};

const datesOf = (d: Record<string, unknown> | null) =>
  [d?.from, d?.to]
    .map((v) => (typeof v === 'string' ? formatDate(v) : 'none'))
    .join(' → ');

function ActionRow({
  letter: l,
  action: a,
  open,
  onSaved,
}: {
  letter: AdminLetter;
  action: LetterAction;
  open: boolean;
  onSaved: (next: LetterActionList) => void;
}) {
  const [doing, setDoing] = useState<
    'done' | 'not_needed' | 'change' | 'reopen' | null
  >(null);
  const [text, setText] = useState('');
  const [evidence, setEvidence] = useState('');
  const [due, setDue] = useState('');
  const [owner, setOwner] = useState('');
  const counting = a.deadlines.find((d) => d.counts) ?? a.deadlines[0];
  const [ofLetter, setOfLetter] = useState(counting.letterId);
  const [office, setOffice] = useState(counting.deadline ?? '');
  const [required, setRequired] = useState(a.required);
  const dateOf = (letterId: string) =>
    a.deadlines.find((d) => d.letterId === letterId)?.deadline ?? '';
  const officeChanged = office !== dateOf(ofLetter);
  const save = useMutation({
    mutationFn: () =>
      doing === 'reopen'
        ? reopenAction(l.id, a.id, text.trim())
        : doing === 'change'
          ? changeAction(l.id, a.id, {
              ...(due ? { dueDate: due } : {}),
              ...(owner ? { ownerId: owner } : {}),
              ...(officeChanged
                ? {
                    officeDeadline: office || null,
                    deadlineLetterId: ofLetter,
                  }
                : {}),
              ...(required !== a.required ? { required } : {}),
              reason: text.trim(),
            })
          : settleAction(l.id, a.id, {
              result: doing!,
              outcome: text.trim(),
              evidence: evidence.trim() || null,
            }),
    onSuccess: (next) => {
      setDoing(null);
      setText('');
      setEvidence('');
      setDue('');
      setOwner('');
      onSaved(next);
    },
  });
  const start = (what: typeof doing) => {
    save.reset();
    setRequired(a.required);
    setOfLetter(counting.letterId);
    setOffice(counting.deadline ?? '');
    setDoing(what);
  };
  const facts = [
    a.kindLabel !== a.title && a.kindLabel,
    a.person && personLabel(a.person),
    a.period,
    a.status === 'open' && a.task && `due ${formatDate(a.task.dueDate)}`,
    a.status === 'open' &&
      a.task &&
      (a.task.owner ? (a.task.owner.name ?? a.task.owner.email) : 'no owner'),
    a.currentDeadline && `office asks by ${formatDate(a.currentDeadline)}`,
    a.officeDeadline &&
      a.officeDeadline !== a.currentDeadline &&
      `first date ${formatDate(a.officeDeadline)}`,
  ].filter(Boolean);
  const process =
    l.case && !settledElsewhere(a) ? processLink(a, l.case.claimId) : null;
  const changed = !!due || !!owner || officeChanged || required !== a.required;
  return (
    <li className="space-y-2 px-3 py-2 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium text-gray-900">{a.title}</p>
          <p className="text-gray-600">{facts.join(' · ')}</p>
          {a.instructions && (
            <p className="whitespace-pre-line text-gray-700">
              {a.instructions}
            </p>
          )}
          {a.outcome && <p className="text-gray-700">{a.outcome}</p>}
          {a.evidence && (
            <p className="text-gray-700">Evidence: {a.evidence}</p>
          )}
          {deadlineNotices(a, formatDate).map((text) => (
            <p key={text} className="text-amber-700">
              {text}
            </p>
          ))}
          {a.links.map((x) => (
            <p key={x.letterId} className="text-gray-600">
              {x.role === 'reminder' ? 'Reminder' : 'First letter'}:{' '}
              <Link href={`/letters/${x.letterId}`} className="underline">
                {x.fileName}
              </Link>
              {x.deadline ? ` · ${formatDate(x.deadline)}` : ''}
            </p>
          ))}
        </div>
        <span className="flex gap-1">
          {!a.required && <Pill>Optional</Pill>}
          <Pill tone={STATUS[a.status].tone}>{STATUS[a.status].text}</Pill>
        </span>
      </div>
      {settledElsewhere(a) && l.case && (
        <p className="text-gray-600">
          Asked of the client.{' '}
          <Link
            href={requestLink(a.kind, l.case.claimId)}
            className="underline"
          >
            Accept or close the request on the claim
          </Link>
        </p>
      )}
      {a.kind === 'forward_documents' && a.status === 'open' && l.case && (
        <p className="text-gray-600">
          <Link href={forwardLink(l.case.claimId, l.id)} className="underline">
            Record what was forwarded on the claim
          </Link>
          , then settle this action here.
        </p>
      )}
      {process && (
        <p className="text-gray-600">
          <Link href={process.href} className="underline">
            {process.text}
          </Link>
        </p>
      )}
      {a.kind === 'start_child_periods' &&
        a.status === 'open' &&
        !settledElsewhere(a) &&
        l.case && (
          <p className="text-gray-600">
            <Link
              href={childRaisingLink(l.case.claimId, l.id)}
              className="underline"
            >
              Ask the client the questions on the claim
            </Link>
          </p>
        )}
      {!doing && (
        <div className="flex flex-wrap gap-2">
          {open && a.status === 'open' && !settledElsewhere(a) && (
            <>
              <Button size="sm" onClick={() => start('done')}>
                Done
              </Button>
              <Button size="sm" onClick={() => start('not_needed')}>
                Not needed
              </Button>
            </>
          )}
          {open && a.status === 'open' && (
            <Button size="sm" onClick={() => start('change')}>
              Change
            </Button>
          )}
          {mayReopen(a) && l.status !== 'outside' && (
            <Button size="sm" onClick={() => start('reopen')}>
              Open again
            </Button>
          )}
        </div>
      )}
      {doing && (
        <Box>
          {doing === 'change' && (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <Text
                  id={`new-due-${a.id}`}
                  label="New due date"
                  type="date"
                  min={today()}
                  value={due}
                  onChange={setDue}
                />
                <OwnerSelect
                  id={`new-owner-${a.id}`}
                  value={owner}
                  empty="No change"
                  onChange={setOwner}
                />
                {a.deadlines.length > 1 && (
                  <Field
                    label="Letter the office’s date is in"
                    htmlFor={`of-letter-${a.id}`}
                  >
                    <select
                      id={`of-letter-${a.id}`}
                      value={ofLetter}
                      onChange={(e) => {
                        setOfLetter(e.target.value);
                        setOffice(dateOf(e.target.value));
                      }}
                      className={inputClass}
                    >
                      {a.deadlines.map((d) => (
                        <option key={d.letterId} value={d.letterId}>
                          {d.fileName}
                          {d.letterDate
                            ? ` · of ${formatDate(d.letterDate)}`
                            : ' · letter date not known'}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                <Text
                  id={`new-office-date-${a.id}`}
                  label="Office asks by"
                  type="date"
                  hint={deadlineHint(a.deadlines, ofLetter)}
                  value={office}
                  onChange={setOffice}
                />
              </div>
              <label className="flex items-center gap-2 text-gray-700">
                <input
                  type="checkbox"
                  checked={required}
                  onChange={(e) => setRequired(e.target.checked)}
                />
                Required: the letter stays open until this is settled
              </label>
            </>
          )}
          <Text
            id={`text-${a.id}`}
            label={
              doing === 'done'
                ? 'What was done (required)'
                : doing === 'not_needed'
                  ? 'Why it is not needed (required)'
                  : 'Reason (required)'
            }
            value={text}
            onChange={setText}
          />
          {doing === 'done' && (
            <Text
              id={`evidence-${a.id}`}
              label="Evidence"
              hint="For example the file name or the tracking number."
              value={evidence}
              onChange={setEvidence}
            />
          )}
          <Buttons
            label="Save"
            ready={!!text.trim() && (doing !== 'change' || changed)}
            pending={save.isPending}
            error={save.error}
            onSave={() => save.mutate()}
            onClose={() => setDoing(null)}
          />
        </Box>
      )}
      {a.history.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs text-gray-500">
            History
          </summary>
          <ul className="mt-1 space-y-0.5 text-xs text-gray-600">
            {a.history.map((h, i) => (
              <li key={i}>
                {formatDate(h.at, true)} · {EVENTS[h.event] ?? h.event}
                {h.by ? ` · ${h.by}` : ''}
                {h.event === 'corrected' ? ` · ${datesOf(h.details)}` : ''}
                {h.text ? ` · ${h.text}` : ''}
              </li>
            ))}
          </ul>
        </details>
      )}
    </li>
  );
}
