'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { settingsHref } from '@/lib/settings-groups';
import { useSearchParams } from 'next/navigation';
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { Search } from 'lucide-react';
import {
  ANSWER_LABELS,
  ANSWER_VALUE_LABELS,
  BLOCK_REASON_LABELS,
  getEligibilityLeads,
  getEligibilityLeadSources,
  LEAD_STATUS_OPTIONS,
  RESULT_LABELS,
  setEligibilityLeadStatus,
  SIGNUP_STATE_LABELS,
  type EligibilityLeadKind,
  type EligibilityLeadListItem,
  type EligibilityLeadQuery,
  type EligibilityLeadStatus,
  type SignupState,
} from '@/lib/eligibility-leads-api';
import { ApplicationReminders } from '@/components/ApplicationReminders';
import {
  changeQuery,
  changeTab,
  NO_FILTERS,
  signupCountsNote,
} from '@/lib/eligibility-leads-filters';
import {
  Button,
  EmptyState,
  ErrorText,
  Fact,
  FactGroup,
  Field,
  PageHeader,
  Pagination,
  Pill,
  Spinner,
  StatusDot,
  formatDate,
  inputClass,
  type Tone,
} from '@/components/ui';
import { followUpText } from '@/lib/order-rules';
import { useCan } from '@/contexts/AuthContext';
import { PrivacyRequestsCard } from '@/components/PrivacyRequestsCard';

/**
 * GPR eligibility check (/check/3-step). The check runs in the visitor's
 * browser; these are the three moments the backend keeps a record: a free
 * review request from a negative result (answer by e-mail, then set the
 * status), a filing-date reminder (sent automatically two months before the
 * date) and the answers a visitor confirmed when creating an account.
 * Search, filters and paging run on the server.
 */

const TABS: { kind: EligibilityLeadKind; label: string; hint: string }[] = [
  {
    kind: 'review',
    label: 'Free reviews',
    hint: 'Visitors with a negative result who asked for a free review. Reply by e-mail, then mark the request.',
  },
  {
    kind: 'reminder',
    label: 'Reminders',
    hint: 'Visitors who asked to be reminded before their filing date. The reminder goes out automatically.',
  },
  {
    kind: 'signup',
    label: 'Sign-ups',
    hint: 'Visitors who confirmed their eligibility answers to create an account, and how far their application is.',
  },
];

const STATUS_TONE: Record<string, Tone> = {
  open: 'wait',
  replied: 'good',
  closed: 'neutral',
};
const STATUS_LABEL: Record<string, string> = {
  open: 'Open',
  replied: 'Replied',
  closed: 'Closed',
};

const RESULT_TONE: Record<string, Tone> = {
  PROCEED: 'good',
  PROCEED_FROM_DATE: 'info',
  NOT_NOW: 'bad',
};

const SIGNUP_TONE: Record<SignupState, Tone> = {
  registered: 'neutral',
  in_progress: 'info',
  dormant: 'wait',
  order_placed: 'good',
  no_account: 'neutral',
  ended: 'bad',
};

const blockLabel = (code: string | null) =>
  code ? (BLOCK_REASON_LABELS[code] ?? code) : null;

const nameOf = (l: EligibilityLeadListItem) =>
  [l.firstName, l.lastName].filter(Boolean).join(' ');

function answerValue(key: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  const s = String(value);
  return ANSWER_VALUE_LABELS[key]?.[s] ?? s;
}

export default function EligibilityLeadsPage() {
  const can = useCan();
  // The link of a staff task names its enquiry: that one alone, open.
  const wanted = useSearchParams().get('lead') ?? undefined;
  const [query, setQuery] = useState<EligibilityLeadQuery>({
    type: 'review',
    ...NO_FILTERS,
    id: wanted,
  });
  useEffect(() => {
    if (wanted) setQuery({ type: 'review', ...NO_FILTERS, id: wanted });
  }, [wanted]);
  const [searchInput, setSearchInput] = useState('');
  const kind = query.type;
  const patch = (p: Partial<EligibilityLeadQuery>) =>
    setQuery((q) => changeQuery(q, p));

  const leads = useQuery({
    queryKey: ['admin-eligibility-leads', query],
    queryFn: () => getEligibilityLeads(query),
    // Old rows stay while a page or filter loads, but not across tabs.
    placeholderData: (previous, previousQuery) =>
      (previousQuery?.queryKey[1] as EligibilityLeadQuery | undefined)?.type ===
      kind
        ? keepPreviousData(previous)
        : undefined,
  });
  const sources = useQuery({
    queryKey: ['admin-eligibility-lead-sources', kind],
    queryFn: () => getEligibilityLeadSources(kind),
  });
  const tab = TABS.find((t) => t.kind === kind) ?? TABS[0];
  const data = leads.data;
  const filtered = !!(
    query.id ||
    query.search ||
    query.from ||
    query.to ||
    query.source ||
    query.status
  );
  const reset = () => {
    setSearchInput('');
    patch({ ...NO_FILTERS, id: undefined });
  };

  return (
    <div>
      <PageHeader
        title="Eligibility leads"
        subtitle="Records from the GPR eligibility check. The check runs in the visitor's browser; these are the answers they gave when they asked for a review, a reminder or created an account."
      />
      {can('settings.edit') && (
        <p className="mb-4 text-sm text-gray-500">
          “Countries we don’t serve” is now under{' '}
          <Link
            href={settingsHref('eligibility-rules')}
            className="font-medium text-brand-dark hover:underline"
          >
            Settings → Eligibility &amp; directories
          </Link>
          .
        </p>
      )}
      <div className="mb-4 flex gap-1 overflow-x-auto border-b border-gray-200">
        {TABS.map((t) => (
          <button
            key={t.kind}
            onClick={() =>
              setQuery((q) => ({ ...changeTab(q, t.kind), id: undefined }))
            }
            className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm ${
              kind === t.kind
                ? 'border-brand-dark font-medium text-brand-dark'
                : 'border-transparent text-gray-500 hover:text-gray-800'
            }`}
          >
            {t.label}
            {data ? ` (${data.tabCounts[t.kind]})` : ''}
          </button>
        ))}
      </div>
      <p className="mb-4 text-sm text-gray-500">{tab.hint}</p>
      {query.id && (
        <p className="mb-4 flex flex-wrap items-center gap-2 text-sm text-gray-700">
          Only the enquiry of your task is shown.
          <Button size="sm" onClick={reset}>
            Show all
          </Button>
        </p>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          patch({ search: searchInput.trim() });
        }}
        className="mb-3 flex flex-wrap items-end gap-2"
      >
        <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-gray-400" />
          <input
            id="leads-search"
            type="search"
            aria-label="Search leads"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={
              kind === 'signup'
                ? 'Name, e-mail, file number or claim ID'
                : 'Name or e-mail'
            }
            className={`${inputClass} pl-8`}
          />
        </div>
        <Button type="submit">Search</Button>
        <Field label="From" htmlFor="leads-from">
          <input
            id="leads-from"
            type="date"
            value={query.from}
            max={query.to || undefined}
            onChange={(e) => patch({ from: e.target.value })}
            className={inputClass}
          />
        </Field>
        <Field label="To" htmlFor="leads-to">
          <input
            id="leads-to"
            type="date"
            value={query.to}
            min={query.from || undefined}
            onChange={(e) => patch({ to: e.target.value })}
            className={inputClass}
          />
        </Field>
        <Field label="Source" htmlFor="leads-source">
          <select
            id="leads-source"
            value={query.source}
            onChange={(e) => patch({ source: e.target.value })}
            className={inputClass}
          >
            <option value="">All sources</option>
            {query.source &&
              !sources.data?.some((s) => s.key === query.source) && (
                <option value={query.source}>Not in this tab</option>
              )}
            {sources.data?.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label} ({s.count})
              </option>
            ))}
          </select>
        </Field>
        {filtered && (
          <Button type="button" variant="ghost" onClick={reset}>
            Clear filters
          </Button>
        )}
      </form>

      <div className="mb-4 flex flex-wrap items-center gap-1.5">
        {[{ value: '', label: 'All' }, ...LEAD_STATUS_OPTIONS[kind]].map(
          (s) => (
            <Button
              key={s.value}
              size="sm"
              variant={query.status === s.value ? 'primary' : 'secondary'}
              aria-pressed={query.status === s.value}
              onClick={() => patch({ status: s.value })}
            >
              {s.label}
              {data
                ? ` (${
                    s.value
                      ? (data.statusCounts[s.value] ?? 0)
                      : data.tabCounts[kind]
                  })`
                : ''}
            </Button>
          )
        )}
        {kind === 'signup' && data && (
          <span className="text-xs text-gray-500">
            {signupCountsNote(data.statusCounts)}
          </span>
        )}
      </div>

      {leads.isLoading && <Spinner />}
      {leads.isError && (
        <ErrorText error={leads.error} fallback="Could not load leads" />
      )}
      {data && data.leads.length === 0 && (
        <EmptyState
          title={
            filtered
              ? `No ${tab.label.toLowerCase()} match`
              : `No ${tab.label.toLowerCase()} yet`
          }
          hint={
            filtered
              ? 'Change or clear the filters.'
              : 'Records appear here as soon as visitors use the check.'
          }
        />
      )}
      <div className="space-y-3">
        {data?.leads.map((l) => (
          <LeadCard
            key={l.id}
            lead={l}
            kind={kind}
            initiallyOpen={l.id === query.id}
          />
        ))}
      </div>
      {data && (
        <div className="mt-3">
          <Pagination
            page={data.page}
            limit={data.limit}
            total={data.total}
            onPage={(page) => patch({ page })}
          />
        </div>
      )}
    </div>
  );
}

function LeadCard({
  lead: l,
  kind,
  initiallyOpen,
}: {
  lead: EligibilityLeadListItem;
  kind: EligibilityLeadKind;
  initiallyOpen: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const name = nameOf(l) || l.signup?.claimName || '';
  const block = blockLabel(l.blockReason);
  const a = l.answers ?? {};

  let sub = '';
  if (kind === 'reminder') {
    sub = l.reminderSentAt
      ? `Reminder sent ${formatDate(l.reminderSentAt)}`
      : l.reminderStoppedAt
        ? `Reminder stopped ${formatDate(l.reminderStoppedAt)}: ordered`
        : `Reminder due ${formatDate(l.reminderDueOn)}`;
  } else if (kind === 'review') {
    sub = followUpText(l, (d) => formatDate(d)).join(' · ');
  } else if (kind === 'signup') {
    sub = `Eligibility answers confirmed ${formatDate(l.attestedAt, true)}`;
  }

  return (
    <div className="rounded-lg border border-gray-200 bg-white">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full flex-col gap-2 px-4 py-3 text-left sm:flex-row sm:items-center sm:gap-4"
      >
        <div className="min-w-0 flex-1">
          <p className="break-words text-sm font-medium text-gray-900">
            {name || l.email}
          </p>
          <p className="mt-0.5 break-words text-xs text-gray-500">
            {name ? `${l.email} · ` : ''}
            {formatDate(l.createdAt, true)}
            {sub ? ` · ${sub}` : ''}
          </p>
          <p className="mt-0.5 break-words text-xs text-gray-600">
            {[
              a.citizenship ? `Citizen ${a.citizenship}` : null,
              a.residence ? `lives in ${a.residence}` : null,
              l.fileFrom ? `file from ${formatDate(l.fileFrom)}` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <p className="mt-0.5 break-words text-xs text-gray-500">
            Source: {l.source.label}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {block && <Pill tone="bad">{block}</Pill>}
          {l.result && (
            <Pill tone={RESULT_TONE[l.result] ?? 'neutral'}>
              {RESULT_LABELS[l.result] ?? l.result}
            </Pill>
          )}
          {kind === 'review' && (
            <StatusDot tone={STATUS_TONE[l.status ?? 'open'] ?? 'neutral'}>
              {STATUS_LABEL[l.status ?? 'open'] ?? l.status}
            </StatusDot>
          )}
          {l.signup && (
            <StatusDot tone={SIGNUP_TONE[l.signup.state]}>
              {SIGNUP_STATE_LABELS[l.signup.state]}
            </StatusDot>
          )}
        </div>
      </button>
      {l.signup && <SignupLine signup={l.signup} />}
      {open && <LeadDetail lead={l} kind={kind} />}
    </div>
  );
}

/** Progress of a sign-up, on the collapsed row (outside the toggle). */
function SignupLine({
  signup: s,
}: {
  signup: NonNullable<EligibilityLeadListItem['signup']>;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 pb-3 text-xs text-gray-600">
      <span>Last activity: {formatDate(s.lastActivityAt, true)}</span>
      <span>Last completed step: {s.lastStep?.label ?? 'none'}</span>
      {s.accountEmail && <span>E-mail now: {s.accountEmail}</span>}
      {s.claimId && s.reminders && (
        <ApplicationReminders
          claimId={s.claimId}
          open={s.state !== 'order_placed' && s.state !== 'ended'}
          status={s.reminders}
        />
      )}
      {s.claimId ? (
        <Link
          href={`/claims/${s.claimId}`}
          className="font-medium text-brand-dark hover:underline"
        >
          {s.state === 'order_placed' ? 'Open claim' : 'Open application'}
          {` ${s.claimRef ?? s.claimId.slice(0, 8)}`}
        </Link>
      ) : (
        <span>No application yet</span>
      )}
    </div>
  );
}

function LeadDetail({
  lead: l,
  kind,
}: {
  lead: EligibilityLeadListItem;
  kind: EligibilityLeadKind;
}) {
  const qc = useQueryClient();
  const setStatus = useMutation({
    mutationFn: (status: EligibilityLeadStatus) =>
      setEligibilityLeadStatus(l.id, status),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ['admin-eligibility-leads'] }),
  });
  const answers = Object.entries(l.answers ?? {});
  const block = blockLabel(l.blockReason);

  return (
    <div className="space-y-4 border-t border-gray-100 px-4 py-4">
      {kind === 'review' && (
        <div className="space-y-2">
          {l.message && (
            <p className="whitespace-pre-wrap break-words rounded-md bg-gray-50 px-3 py-2 text-sm text-gray-800">
              {l.message}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={`mailto:${l.email}`}
              className="text-sm font-medium text-brand-dark hover:underline"
            >
              Reply by e-mail
            </a>
            <span className="flex-1" />
            {(['open', 'replied', 'closed'] as const).map((s) => (
              <Button
                key={s}
                size="sm"
                variant={l.status === s ? 'primary' : 'secondary'}
                disabled={setStatus.isPending || l.status === s}
                onClick={() => setStatus.mutate(s)}
              >
                {s === 'open'
                  ? 'Reopen'
                  : s === 'replied'
                    ? 'Mark replied'
                    : 'Close'}
              </Button>
            ))}
          </div>
          {setStatus.isError && (
            <ErrorText
              error={setStatus.error}
              fallback="Could not update the status"
            />
          )}
        </div>
      )}

      <FactGroup title="Check">
        <Fact
          label="Result"
          value={l.result ? (RESULT_LABELS[l.result] ?? l.result) : null}
        />
        <Fact
          label="Block reason"
          value={block ? `${block} (${l.blockReason})` : null}
        />
        <Fact label="Rule set" value={l.ruleSet} />
        <Fact
          label="File from"
          value={l.fileFrom ? formatDate(l.fileFrom) : null}
        />
        {kind === 'reminder' && (
          <>
            <Fact label="Reminder due" value={formatDate(l.reminderDueOn)} />
            <Fact
              label="Reminder sent"
              value={
                l.reminderSentAt
                  ? formatDate(l.reminderSentAt, true)
                  : l.reminderStoppedAt
                    ? 'Stopped: the person has ordered'
                    : 'Not yet'
              }
            />
          </>
        )}
        {kind === 'signup' && (
          <Fact
            label="Eligibility answers confirmed"
            value={formatDate(l.attestedAt, true)}
          />
        )}
        {kind === 'review' && (
          <>
            <Fact
              label="Replied"
              value={
                l.repliedAt
                  ? `${formatDate(l.repliedAt, true)}${l.followUp?.repliedBy ? ` by ${l.followUp.repliedBy}` : ''}`
                  : null
              }
            />
            <Fact label="Task owner" value={l.followUp?.task?.owner} />
            <Fact
              label="Task due"
              value={
                l.followUp?.task ? formatDate(l.followUp.task.dueDate) : null
              }
            />
            <Fact
              label="Team notice"
              value={
                l.teamNoticeSentAt
                  ? `Sent ${formatDate(l.teamNoticeSentAt, true)}`
                  : 'Not mailed'
              }
            />
          </>
        )}
      </FactGroup>

      <FactGroup title="Answers">
        {answers.length === 0 && (
          <Fact label="Answers" value="None recorded" wide />
        )}
        {answers.map(([key, value]) => (
          <Fact
            key={key}
            label={ANSWER_LABELS[key] ?? key}
            value={answerValue(key, value)}
          />
        ))}
      </FactGroup>

      <FactGroup title="Attribution">
        <Fact label="Source" value={l.source.label} wide />
        <Fact label="Partner placement" value={l.placement} />
        <Fact label="Referrer" value={l.referrer} wide />
        <Fact label="Landing page" value={l.landingPage} wide />
        <Fact label="Via" value={l.via} />
        <Fact label="UTM source" value={l.utmSource} />
        <Fact label="UTM medium" value={l.utmMedium} />
        <Fact label="UTM campaign" value={l.utmCampaign} />
        <Fact label="UTM term" value={l.utmTerm} />
        <Fact label="UTM content" value={l.utmContent} />
        <Fact label="gclid" value={l.gclid} />
        <Fact label="fbclid" value={l.fbclid} />
        {l.source.key.startsWith('site:') && (
          <Fact
            label="Note"
            value="A referring website alone does not show whether the visit was paid."
            wide
          />
        )}
      </FactGroup>

      <PrivacyRequestsCard
        record="lead"
        recordId={l.id}
        wrap={(body, action) => (
          <section className="space-y-2 border-t border-gray-200 pt-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                Privacy requests
              </h3>
              {action}
            </div>
            {body}
          </section>
        )}
      />
    </div>
  );
}
