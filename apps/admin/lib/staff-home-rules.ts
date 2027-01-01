/**
 * What Home shows and where its links go, apart from React. Tested in
 * packages/functions/src/utils/staff-home-rules.test.ts (this app has no
 * test runner), so import types only.
 */
import type { AssignResult, QueueGroup, QueueTask } from './staff-home-api';
import type { TaskPerson } from './staff-tasks-api';

export type HomeTab = 'my_work' | 'team' | 'management';
export const HOME_TABS: { key: HomeTab; label: string }[] = [
  { key: 'my_work', label: 'My Work' },
  { key: 'team', label: 'Team Overview' },
  { key: 'management', label: 'Management' },
];

export const GROUP_LABELS: Record<QueueGroup, string> = {
  urgent: 'Urgent',
  overdue: 'Overdue',
  today: 'Due today',
  upcoming: 'Upcoming',
};
export const GROUPS = Object.keys(GROUP_LABELS) as QueueGroup[];

// ---------------------------------------------------------------- greeting

/** `count`: urgent, overdue and due today together; null: not known yet. */
export function greeting(
  hour: number,
  firstName: string | null | undefined,
  count: number | null
): string {
  const part =
    hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const hello = firstName?.trim()
    ? `${part}, ${firstName.trim()}.`
    : `${part}.`;
  if (count === null) return hello;
  return `${hello} You have ${count} ${count === 1 ? 'task' : 'tasks'} requiring attention today.`;
}

// ----------------------------------------------------------------- context

/** Which list, with which filters. Lives in the address of Home. */
export interface QueueContext {
  tab: HomeTab;
  /** My Work: the tasks nobody has yet. */
  scope?: 'unassigned';
  /** My Work: one of the filters the server offers. */
  filter?: string;
  /** Team Overview: a staff id, 'unassigned', 'former' or 'all'. */
  owner?: string;
  /** Team Overview: the count that was selected. */
  group?: QueueGroup | 'current';
  /** My Work: Upcoming is unfolded. */
  upcoming?: boolean;
}

export function contextQuery(ctx: QueueContext): string {
  const q = new URLSearchParams({ tab: ctx.tab });
  if (ctx.scope) q.set('scope', ctx.scope);
  if (ctx.filter && ctx.filter !== 'all') q.set('filter', ctx.filter);
  if (ctx.owner) q.set('owner', ctx.owner);
  if (ctx.owner && ctx.group) q.set('group', ctx.group);
  if (ctx.upcoming) q.set('upcoming', '1');
  return q.toString();
}

/** `fallback`: the tab when the address names none. */
export function parseContext(
  query: { get(name: string): string | null },
  fallback: HomeTab = 'my_work'
): QueueContext {
  const tab = query.get('tab');
  const group = query.get('group');
  const owner = query.get('owner') || undefined;
  const scope = query.get('scope');
  return {
    tab: HOME_TABS.find((t) => t.key === tab)?.key ?? fallback,
    scope: scope === 'unassigned' ? scope : undefined,
    filter: query.get('filter') || undefined,
    owner,
    group:
      owner && (group === 'current' || GROUPS.some((g) => g === group))
        ? (group as QueueContext['group'])
        : undefined,
    upcoming: query.get('upcoming') === '1' || undefined,
  };
}

export const homeHref = (ctx: QueueContext, taskId?: string | null) =>
  `/home?${contextQuery(ctx)}${taskId ? `#task-${taskId}` : ''}`;

// -------------------------------------------------------------------- list

/** Work that arrived and can be done now, whatever its date. */
const REVIEW_TYPES = [
  'application_review',
  'correction_review',
  'upload_check',
  'identity_change_review',
  'eligibility_review',
  'firm_release',
  'application_by_hand',
  'drv_letter',
  'letter_original',
  'rejection_review',
  'objection_deadline',
  'complaint_decision',
  'friend_reward',
  'partner_conflict',
  'inactive_order',
  'internal_review',
  'senior_review',
  'possible_duplicate',
  'additional_service_check',
];
export const isReview = (t: Pick<QueueTask, 'type'>) =>
  REVIEW_TYPES.includes(t.type);

/** The tasks of this filter or count, in the order of the list. */
export function filterQueue<T extends Pick<QueueTask, 'filters' | 'group'>>(
  tasks: T[],
  ctx: QueueContext
): T[] {
  return tasks.filter(
    (t) =>
      (!ctx.filter || ctx.filter === 'all' || t.filters.includes(ctx.filter)) &&
      (!ctx.group ||
        (ctx.group === 'current'
          ? t.group !== 'upcoming'
          : t.group === ctx.group))
  );
}

/**
 * What is on the screen: on My Work a folded Upcoming still shows the
 * reviews that can be done now.
 */
export function visibleQueue<
  T extends Pick<QueueTask, 'filters' | 'group' | 'type'>,
>(tasks: T[], ctx: QueueContext): T[] {
  return filterQueue(tasks, ctx).filter(
    (t) =>
      ctx.tab !== 'my_work' ||
      ctx.upcoming ||
      t.group !== 'upcoming' ||
      isReview(t)
  );
}

// ------------------------------------------------------------------- links

type TaskFacts = Pick<QueueTask, 'type' | 'source' | 'claim' | 'createdByRule'>;

/** The section where the work of this task is done. */
export function taskTarget(
  t: TaskFacts,
  /** False for the caller, who has no claim pages. */
  caseStaff: boolean
): { path: string; hash: string; label: string } | null {
  // The call screen: the result is saved there, which closes the task.
  if (t.type === 'pension_office_call' && t.claim)
    return { path: `/calls?claim=${t.claim.id}`, hash: '', label: 'Open call' };
  if (!caseStaff) return { path: '/calls', hash: '', label: 'Open calls' };
  if (t.source?.type === 'drv_letter')
    return {
      path: `/letters?letter=${t.source.id}`,
      hash: '',
      label: 'Open letter',
    };
  if (t.source?.type === 'letter_text' || t.source?.type === 'letter_action')
    return { path: `/letters/${t.source.id}`, hash: '', label: 'Open letter' };
  if (t.source?.type === 'drv_rejection')
    return t.claim
      ? {
          path: `/claims/${t.claim.id}`,
          hash: 'rejection',
          label: 'Open rejection',
        }
      : { path: '/letters', hash: '', label: 'Open letters' };
  if (t.source?.type === 'complaint' && t.claim)
    return {
      path: `/claims/${t.claim.id}`,
      hash: 'complaints',
      label: 'Open complaint',
    };
  if (t.source?.type === 'lead')
    return {
      path: `/eligibility-leads?lead=${t.source.id}`,
      hash: '',
      label: 'Open enquiry',
    };
  if (t.source?.type === 'service_check')
    return {
      path: `/additional-services?check=${t.source.id}`,
      hash: '',
      label: 'Open check',
    };
  if (t.source?.type === 'privacy_request')
    return {
      path: `/privacy-requests?request=${t.source.id}`,
      hash: '',
      label: 'Open privacy request',
    };
  if (t.source?.type === 'retention_batch')
    return {
      path: `/privacy-requests?batch=${t.source.id}`,
      hash: '',
      label: 'Open trial run',
    };
  if (t.source?.type === 'inactive_order')
    return {
      path: `/inactive-orders?claim=${t.source.id}`,
      hash: '',
      label: 'Open inactive order',
    };
  if (t.source?.type === 'possible_duplicate')
    return {
      path: '/payments?tab=attention',
      hash: '',
      label: 'Open payments',
    };
  if (t.source?.type === 'email_backlog')
    return {
      path: '/payouts/stuck-emails',
      hash: '',
      label: 'Open the list',
    };
  if (t.source?.type === 'outside_handoff')
    return {
      path: '/payments?tab=attention',
      hash: 'outside',
      label: 'Open payment',
    };
  if (t.source?.type === 'friend_reward')
    return {
      path: '/friend-referrals',
      hash: '',
      label: 'Open friend referrals',
    };
  if (!t.claim) return null;
  const path = `/claims/${t.claim.id}`;
  if (t.source?.type === 'claim_review' || t.source?.type === 'firm_release')
    return { path, hash: 'review', label: 'Open check' };
  if (t.source?.type === 'manual_application')
    return { path, hash: 'application-by-hand', label: 'Open application' };
  if (t.source?.type === 'claim_upload')
    return { path, hash: 'order', label: 'Open upload' };
  if (t.source?.type === 'claim_identity')
    return { path, hash: 'identity', label: 'Open identity step' };
  if (t.source?.type === 'partner_hold')
    return { path, hash: 'partner', label: 'Open partner conflict' };
  if (t.source?.type === 'drv_objection')
    return { path, hash: 'rejection', label: 'Open objection' };
  if (t.source?.type === 'client_request')
    return { path, hash: 'client-requests', label: 'Open request' };
  if (t.source?.type === 'clarification')
    return { path, hash: 'kontenklaerung', label: 'Open Kontenklärung' };
  if (t.source?.type === 'client_reminder')
    return { path, hash: 'document-reminders', label: 'Open reminders' };
  if (
    t.source?.type === 'payout_task' ||
    t.source?.type === 'summitfx_question'
  )
    return { path, hash: 'payout', label: 'Open payout' };
  // The question itself, and "read the answer" for who asked it.
  if (
    t.type === 'internal_review' ||
    t.createdByRule === 'internal_review_answered'
  )
    return { path, hash: 'internal-reviews', label: 'Open internal review' };
  if (t.type === 'customer_update' || t.type === 'senior_review')
    return { path, hash: 'client-emails', label: 'Open client e-mails' };
  return { path, hash: 'tasks', label: 'Open task' };
}

/** The link carries the list along, for "Save and next" and the way back. */
export function taskHref(
  t: TaskFacts & { id: string },
  ctx: QueueContext,
  caseStaff: boolean
): string | null {
  const target = taskTarget(t, caseStaff);
  if (!target) return null;
  const query = new URLSearchParams({ task: t.id, from: contextQuery(ctx) });
  return `${target.path}${target.path.includes('?') ? '&' : '?'}${query}${target.hash ? `#${target.hash}` : ''}`;
}

/** A new query for the same page that stays with its task from Home. */
export function keepTask(
  current: { get(name: string): string | null },
  query: Record<string, string>
): string {
  const next = new URLSearchParams(query);
  for (const key of ['task', 'from']) {
    const value = current.get(key);
    if (value !== null) next.set(key, value);
  }
  return next.toString();
}

/** Time to read the result, or to stay, before the next task opens. */
export const NEXT_AFTER_SECONDS = 5;

/**
 * The seconds until the next task opens; null: it opens on a click only.
 * It never opens by itself over unsaved text, nor once the person uses a
 * field of the page or chose to stay.
 */
export function countdown(
  event: 'done' | 'tick' | 'field_used' | 'stay',
  seconds: number | null,
  unsaved: boolean
): number | null {
  if (unsaved || event === 'field_used' || event === 'stay') return null;
  if (event === 'done') return NEXT_AFTER_SECONDS;
  return seconds === null ? null : Math.max(0, seconds - 1);
}

/** The task the bar shows; `open` null: not loaded yet. */
export interface BarTask {
  id: string;
  open: boolean | null;
}

/**
 * Whether the cards on the page that show tasks have to load again: the
 * bar's task was closed, or the bar went on to another task. Two tasks of
 * one claim share a page, which then stays as it was.
 */
export const cardsAreStale = (before: BarTask | null, now: BarTask): boolean =>
  !!before &&
  (before.id !== now.id || (before.open === true && now.open === false));

/** Of the fields typed in: is one still on the page with text in it? */
export const holdsText = (
  fields: Iterable<{ isConnected: boolean; text: string }>
) => Array.from(fields).some((f) => f.isConnected && !!f.text.trim());

/**
 * The task after this one. `order`: the list as it was when this task was
 * opened; `now`: what is still on it. After the last one it goes on with
 * the first that is left; null: nothing is left.
 */
export function nextTask<T extends { id: string }>(
  order: string[],
  currentId: string,
  now: T[]
): T | null {
  const left = new Map(
    now.filter((t) => t.id !== currentId).map((t) => [t.id, t])
  );
  const at = order.indexOf(currentId);
  const after = at < 0 ? [] : order.slice(at + 1);
  const id = after.find((x) => left.has(x));
  return (id && left.get(id)) || now.find((t) => t.id !== currentId) || null;
}

// -------------------------------------------------------------- assignment

/** People who may own every one of the selected tasks. */
export function commonAssignees(lists: TaskPerson[][]): TaskPerson[] {
  const [first = [], ...rest] = lists;
  return first.filter((p) => rest.every((l) => l.some((q) => q.id === p.id)));
}

/** Taking a task from somebody needs a reason. */
export const reasonNeeded = (
  tasks: Pick<QueueTask, 'owner'>[],
  ownerId: string
) => tasks.some((t) => t.owner && t.owner.id !== ownerId);

/** The outcome in words: a summary, and one line per refused task. */
export function assignSummary(
  result: AssignResult,
  titleOf: (id: string) => string
): { text: string; problems: string[] } {
  const n = result.assigned;
  const same = result.results.filter((r) => r.result === 'unchanged').length;
  return {
    text: [
      `${n} ${n === 1 ? 'task' : 'tasks'} assigned.`,
      same ? `${same} already belonged to this person.` : '',
      result.refused ? `${result.refused} not changed:` : '',
    ]
      .filter(Boolean)
      .join(' '),
    problems: result.results
      .filter((r) => r.result === 'refused')
      .map((r) => `${titleOf(r.id)}: ${r.error ?? 'Not saved'}`),
  };
}

export const ageLabel = (days: number) =>
  days === 0 ? 'today' : days === 1 ? '1 day' : `${days} days`;
