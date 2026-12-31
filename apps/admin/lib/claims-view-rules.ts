/**
 * Views and filters of the Claims page. Which view a claim is in is decided
 * by the server (services/claims-list/rule.ts); this file turns the address
 * of the page into the request and back. Pure; tested in
 * packages/functions/src/utils/claims-view-rules.test.ts.
 */

export type ClaimView =
  | 'intake'
  | 'preparation'
  | 'eligibility'
  | 'vividius'
  | 'office'
  | 'payout'
  | 'closed';
export type ClaimTab = 'all' | Exclude<ClaimView, 'intake'>;

export const CLAIM_TABS: { key: ClaimTab; label: string }[] = [
  { key: 'all', label: 'All claims' },
  { key: 'preparation', label: 'Preparation' },
  { key: 'eligibility', label: 'Waiting for eligibility' },
  { key: 'vividius', label: 'With Vividius' },
  { key: 'office', label: 'With DRV' },
  { key: 'payout', label: 'Payout' },
  { key: 'closed', label: 'Closed' },
];

export interface ClaimPerson {
  key: string;
  label: string;
}

/** What the server says about each claim of the list. */
export interface ClaimWork {
  view: ClaimView;
  stage: string;
  reason: string | null;
  waitingOn: 'client' | 'atlaes' | 'law_firm' | 'office' | 'summitfx' | null;
  stillOpen: string | null;
  office: string | null;
  holds: ('submission' | 'correction' | 'payout')[];
  next: {
    title: string;
    date: string;
    overdue: boolean;
    urgent: boolean;
    owner: ClaimPerson;
  } | null;
  moreSteps: number;
  caseOwner: ClaimPerson | null;
}

export interface ClaimListExtras {
  counts?: Record<ClaimView | 'all', number>;
  offices?: ClaimPerson[];
  owners?: ClaimPerson[];
}

const FILTERS = [
  'q',
  'status',
  'product',
  'route',
  'review',
  'office',
  'owner',
  'hold',
  'closed',
  'intake',
  'sort',
  'dir',
] as const;
type FilterKey = (typeof FILTERS)[number];

/**
 * The filters are those the person chose. The filter behind an old view name
 * is not among them: `preset` names it, and it ends with a click on a tab.
 */
export type ClaimsPageState = {
  view: ClaimTab;
  preset: string;
  page: number;
} & Record<FilterKey, string>;

const NO_FILTERS = Object.fromEntries(FILTERS.map((k) => [k, ''])) as Record<
  FilterKey,
  string
>;

/**
 * The views the page had before, each with the one filter it stood for. A
 * link to one lists the same claims as ever. The filter is for that list
 * only: the counts on the tabs leave it out, and no tab takes it over.
 */
export const OLD_VIEWS: Record<string, Partial<Record<FilterKey, string>>> = {
  'needs-ops': { status: 'submitted' },
  'to-check': { review: 'open' },
  'on-hold': { hold: 'submission' },
  processing: { status: 'processing' },
  'law-firm': { route: 'law_firm' },
  bav: { product: 'bav_cashout' },
  drv: { product: 'drv_refund' },
};

/**
 * What the page opens on without a view or a filter in its address (the menu
 * entry): the work list staff always saw first. Another tab or old view name
 * works too, such as 'all' or 'preparation'.
 */
export const CLAIMS_START_VIEW: string = 'needs-ops';

const isOld = (view: string) =>
  Object.prototype.hasOwnProperty.call(OLD_VIEWS, view);
const presetKeys = (preset: string) =>
  Object.keys(OLD_VIEWS[preset] ?? {}) as FilterKey[];

type Params = { get(name: string): string | null };

export function parseClaimsPage(params: Params): ClaimsPageState {
  const given = params.get('view') ?? '';
  const known = CLAIM_TABS.some((t) => t.key === given) || isOld(given);
  const asked =
    known || FILTERS.some((k) => params.get(k)) ? given : CLAIMS_START_VIEW;
  // A value chosen for the same filter takes its place.
  const preset =
    isOld(asked) && !presetKeys(asked).some((k) => params.get(k)) ? asked : '';
  const page = Number(params.get('page'));
  return {
    ...NO_FILTERS,
    ...Object.fromEntries(
      FILTERS.flatMap((k) => {
        const value = params.get(k);
        return value ? [[k, value]] : [];
      })
    ),
    view: CLAIM_TABS.find((t) => t.key === asked)?.key ?? 'all',
    preset,
    page: Number.isInteger(page) && page > 0 ? page : 1,
  };
}

/** The address of the page for a state; always names the view. */
export function claimsPageUrl(state: ClaimsPageState): string {
  const params = new URLSearchParams({ view: state.preset || state.view });
  for (const k of FILTERS) if (state[k]) params.set(k, state[k]);
  if (state.page > 1) params.set('page', String(state.page));
  return `/claims?${params}`;
}

/** The filters the list is under: the chosen ones and that of the preset. */
export const filtersInUse = (state: ClaimsPageState): ClaimsPageState => ({
  ...state,
  ...OLD_VIEWS[state.preset],
});

/**
 * A change of a filter starts again on page 1. The filter of the preset, once
 * changed or removed by hand, is an ordinary one.
 */
export const changed = (
  state: ClaimsPageState,
  change: Partial<ClaimsPageState>
): ClaimsPageState => ({
  ...state,
  page: 1,
  preset: presetKeys(state.preset).some((k) => k in change) ? '' : state.preset,
  ...change,
});

/** Another view: chosen filters stay, those of one view or a preset go. */
export const switchTab = (
  state: ClaimsPageState,
  view: ClaimTab
): ClaimsPageState =>
  changed(state, {
    view,
    preset: '',
    closed: '',
    intake: '',
    sort: '',
    dir: '',
  });

/** Work by the date of the next step, the others newest first as before. */
export function sortOf(state: ClaimsPageState): {
  sort: string;
  dir: 'asc' | 'desc';
} {
  if (state.sort)
    return { sort: state.sort, dir: state.dir === 'asc' ? 'asc' : 'desc' };
  return ['all', 'closed'].includes(state.view)
    ? { sort: 'createdAt', dir: 'desc' }
    : { sort: 'next', dir: 'asc' };
}

/** A click on a column: the useful direction first, then the other one. */
export function toggleSort(
  state: ClaimsPageState,
  column: string
): ClaimsPageState {
  const now = sortOf(state);
  const first = column === 'next' ? 'asc' : 'desc';
  const dir = now.sort !== column ? first : now.dir === 'asc' ? 'desc' : 'asc';
  return changed(state, { sort: column, dir });
}

export const CLAIM_PAGE_SIZE = 25;

/** The names the server has for the filters a preset can stand for. */
const PRESET_PARAM: Partial<Record<FilterKey, string>> = {
  status: 'status',
  product: 'caseType',
  route: 'handlingRoute',
  review: 'reviewStatus',
  hold: 'submissionHold',
};

/** What the server is asked. */
export function claimsQuery(page: ClaimsPageState) {
  const state = filtersInUse(page);
  const { hold, preset } = state;
  const ours = hold === 'correction' || hold === 'payout';
  return {
    view: state.view === 'all' ? undefined : state.view,
    // This filter is not counted: the tabs do not take it over.
    listOnly: preset ? PRESET_PARAM[presetKeys(preset)[0]] : undefined,
    intake: (state.view === 'all' && !preset && state.intake) || undefined,
    closedAs: (state.view === 'closed' && state.closed) || undefined,
    status: state.status || undefined,
    caseType: state.product || undefined,
    handlingRoute: state.route || undefined,
    reviewStatus: state.review || undefined,
    office: state.office || undefined,
    owner: state.owner || undefined,
    hold: ours ? hold : undefined,
    submissionHold: ours
      ? undefined
      : hold === 'submission'
        ? 'any'
        : hold || undefined,
    search: state.q || undefined,
    ...sortOf(state),
    page: state.page,
    limit: CLAIM_PAGE_SIZE,
  };
}

export const HOLD_OPTIONS: [value: string, label: string][] = [
  ['submission', 'Any submission hold'],
  ['correction', 'Correction hold'],
  ['payout', 'Payout hold'],
];

export const CLOSED_OPTIONS: [value: string, label: string][] = [
  ['completed', 'Completed'],
  ['withdrawn', 'Withdrawn by the client'],
  ['ineligible', 'Not eligible'],
  ['rejected', 'Rejected by the pension office'],
  ['other', 'Rejected, other'],
  ['open_points', 'Still something open'],
];

export const INTAKE_OPTIONS: [value: string, label: string][] = [
  ['', 'All'],
  ['without', 'Submitted'],
  ['only', 'Not finished'],
];

export const NO_ONE = 'none';

const WAITING_ON: Record<string, string> = {
  client: 'Client',
  atlaes: 'ATLAES',
  law_firm: 'Law firm',
  summitfx: 'SummitFX',
};

/** Who has to act before the claim moves on. */
export function waitingOnLabel(
  work: Pick<ClaimWork, 'waitingOn'>,
  product: string
): string | null {
  if (!work.waitingOn) return null;
  if (work.waitingOn === 'office')
    return product === 'drv_refund'
      ? 'Pension office'
      : product === 'bav_cashout'
        ? 'Provider'
        : 'Pension fund';
  return WAITING_ON[work.waitingOn];
}

/** The case owner, only when somebody else does the next step. */
export const otherCaseOwner = (
  work: Pick<ClaimWork, 'next' | 'caseOwner'>
): string | null =>
  work.caseOwner && work.caseOwner.key !== work.next?.owner.key
    ? work.caseOwner.label
    : null;

/** The filters in use, as chips; `clear` is the change that removes one. */
export function filterChips(
  page: ClaimsPageState,
  labels: {
    status: Record<string, string>;
    product: Record<string, string>;
    submissionHold: Record<string, string>;
    offices: ClaimPerson[];
    owners: ClaimPerson[];
  }
): { label: string; clear: Partial<ClaimsPageState> }[] {
  const state = filtersInUse(page);
  const of = (options: [string, string][], value: string) =>
    options.find(([v]) => v === value)?.[1];
  const named = (list: ClaimPerson[], value: string, none: string) =>
    value === NO_ONE
      ? none
      : (list.find((o) => o.key === value)?.label ?? value);
  const text: [FilterKey, string | false][] = [
    ['q', `“${state.q}”`],
    ['status', `Status: ${labels.status[state.status] ?? state.status}`],
    ['product', labels.product[state.product] ?? state.product],
    ['route', state.route === 'law_firm' ? 'Law firm' : 'Direct'],
    ['review', 'ATLAES check open'],
    ['office', named(labels.offices, state.office, 'Pension office not known')],
    ['owner', named(labels.owners, state.owner, 'Nobody assigned')],
    [
      'hold',
      of(HOLD_OPTIONS, state.hold) ??
        labels.submissionHold[state.hold] ??
        state.hold,
    ],
    [
      'closed',
      state.view === 'closed' && (of(CLOSED_OPTIONS, state.closed) ?? ''),
    ],
  ];
  return text.flatMap(([key, label]) =>
    state[key] && label ? [{ label, clear: { [key]: '' } }] : []
  );
}
