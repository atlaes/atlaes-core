/**
 * What a lead is (launch handover ch. 12, "Lead attribution and
 * comparisons"): one per person and refund, dated by the first identifiable
 * enquiry, eligibility review request, filing reminder request or direct
 * sign-up. That first contact also fixes the source and the eligibility;
 * later visits, a registration or an order change neither. Pure.
 */

import { partnerDef } from '../partner-attribution';
import { pageOf, type Page } from './paging';
import {
  changeOf,
  within,
  type Change,
  type LocalTime,
  type Period,
} from './periods';

export type LeadVia =
  | 'enquiry'
  | 'review'
  | 'reminder'
  | 'signup'
  | 'introduction';

/** The result of the check at the first contact. */
export const ELIGIBILITIES = [
  'now',
  'later',
  'undetermined',
  'not_eligible',
] as const;
export type Eligibility = (typeof ELIGIBILITIES)[number];

export interface SourceFacts {
  partner?: string | null;
  placement?: string | null;
  via?: string | null;
  referrer?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmTerm?: string | null;
  gclid?: string | null;
  gbraid?: string | null;
  wbraid?: string | null;
  msclkid?: string | null;
  fbclid?: string | null;
}

/** One recorded contact of a person, before duplicates are removed. */
export interface Contact {
  id: string;
  at: LocalTime;
  via: LeadVia;
  email: string | null;
  /** The account's address, when it is another one today. */
  accountEmail?: string | null;
  userId: string | null;
  name: string | null;
  source: SourceFacts;
  eligibility: Eligibility;
  /** The start of a claim: only this tells one refund from another. */
  claim?: { id: string; survivor: boolean };
  /** Staff corrected the partner of the account, with a reason. */
  corrected?: { partner: string | null; placement: string | null } | null;
}

export type SourceKind = 'affiliate' | 'paid' | 'other' | 'unknown';

export interface LeadSource {
  kind: SourceKind;
  key: string;
  label: string;
  /** Affiliates: channel or placement. Else the campaign and keyword. */
  detailKey: string;
  detailLabel: string;
}

export interface Lead {
  id: string;
  at: LocalTime;
  via: LeadVia;
  email: string | null;
  name: string | null;
  claimId: string | null;
  refund: 'own' | 'survivor';
  eligibility: Eligibility;
  source: LeadSource;
}

/** Tags that say an ad was paid for. A hostname never does. */
const PAID_MEDIUMS = new Set([
  'cpc',
  'ppc',
  'cpm',
  'cpv',
  'paid',
  'sem',
  'paidsearch',
  'paidsocial',
  'displayads',
]);
/** Marks an ad platform puts on a paid click, and that platform. */
const PAID_CLICKS = [
  ['gclid', 'google'],
  ['gbraid', 'google'],
  ['wbraid', 'google'],
  ['msclkid', 'microsoft'],
] as const;
const OWN_HOST =
  /(^|\.)(germanypensionrefund\.com|atlaes\.de|companypension\.de|localhost)$/;

const text = (v: string | null | undefined) => v?.trim() || null;

function hostOf(referrer: string | null | undefined): string | null {
  const host = (text(referrer) ?? '')
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/[/?#:].*$/, '')
    .replace(/^www\./, '');
  return host && !OWN_HOST.test(host) ? host : null;
}

export function sourceOf(s: SourceFacts): LeadSource {
  const partner = text(s.partner);
  const placement = text(s.placement);
  if (partner)
    return {
      kind: 'affiliate',
      key: `partner:${partner}`,
      label: partnerDef(partner)?.label ?? partner,
      detailKey: placement ?? 'none',
      detailLabel: placement ?? 'Placement not recorded',
    };
  const utm = text(s.utmSource)?.toLowerCase() ?? null;
  const campaign = text(s.utmCampaign);
  const keyword = text(s.utmTerm);
  const medium = (text(s.utmMedium) ?? '').toLowerCase().replace(/[^a-z]/g, '');
  const platform = PAID_CLICKS.find(([mark]) => text(s[mark]))?.[1];
  if (platform || PAID_MEDIUMS.has(medium)) {
    const from = utm ?? platform;
    const parts = [
      from ?? 'source not recorded',
      campaign ?? 'campaign not recorded',
      keyword ? `“${keyword}”` : 'keyword not recorded',
    ];
    return {
      kind: 'paid',
      key: 'paid',
      label: 'Paid search and ads',
      detailKey: JSON.stringify([from ?? '', campaign ?? '', keyword ?? '']),
      detailLabel: parts.join(' · '),
    };
  }
  const other = (key: string, label: string): LeadSource => ({
    kind: 'other',
    key,
    label,
    detailKey: campaign ?? 'none',
    detailLabel: campaign ?? 'Campaign not recorded',
  });
  if (utm) return other(`utm:${utm}`, `Campaign tag: ${utm}`);
  if (text(s.fbclid)) return other('click:facebook', 'Link on Facebook');
  const via = text(s.via)?.toLowerCase();
  if (via) return other(`via:${via}`, `Link tag: ${via}`);
  const host = hostOf(s.referrer);
  if (host) return other(`site:${host}`, `Website: ${host}`);
  return {
    kind: 'unknown',
    key: 'none',
    label: 'Not recorded',
    detailKey: 'none',
    detailLabel: 'Not recorded',
  };
}

/** Results of the eligibility check on the site. */
export function eligibilityOf(l: {
  result?: string | null;
  verdict?: string | null;
  fileFrom?: string | null;
  canApplyFrom?: string | null;
}): Eligibility {
  switch (l.result) {
    case 'PROCEED':
      return 'now';
    case 'PROCEED_FROM_DATE':
      return 'later';
    case 'NOT_NOW':
      return 'not_eligible';
  }
  // The older refund widget.
  if (l.verdict === 'ok') return 'now';
  if (l.verdict === 'no') return 'not_eligible';
  if (l.verdict === 'warn' && (l.fileFrom || text(l.canApplyFrom)))
    return 'later';
  return 'undetermined';
}

/** Contacts → leads, newest first. */
export function leadsOf(contacts: Contact[]): Lead[] {
  // The same account or the same address is the same person.
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let root = k;
    while (parent.has(root) && parent.get(root) !== root)
      root = parent.get(root)!;
    parent.set(k, root);
    return root;
  };
  const keysOf = (c: Contact) =>
    [
      c.userId && `u:${c.userId}`,
      c.email && `e:${c.email.trim().toLowerCase()}`,
      c.accountEmail && `e:${c.accountEmail.trim().toLowerCase()}`,
    ].filter((k): k is string => !!k);
  for (const c of contacts) {
    const [first, ...rest] = keysOf(c);
    if (!first) continue;
    for (const k of rest) parent.set(find(k), find(first));
  }
  const people = new Map<string, Contact[]>();
  for (const c of contacts) {
    const [key] = keysOf(c);
    if (!key) continue;
    const root = find(key);
    const known = people.get(root);
    if (known) known.push(c);
    else people.set(root, [c]);
  }

  const out: Lead[] = [];
  for (const all of people.values()) {
    all.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
    const claims = all.filter((c) => c.claim);
    const firstClaim = claims[0]?.claim ?? null;
    // An own refund and one as the surviving spouse are two refunds. The
    // contacts before the first claim belong to that one.
    const second = claims.find(
      (c) => firstClaim && c.claim!.survivor !== firstClaim.survivor
    );
    const corrected = all.find((c) => c.corrected)?.corrected ?? null;
    const lead = (c: Contact, claim: Contact['claim'] | null): Lead => ({
      id: c.id,
      at: c.at,
      via: c.via,
      email: c.email ?? c.accountEmail ?? null,
      name: c.name ?? all.find((x) => x.name)?.name ?? null,
      claimId: claim?.id ?? null,
      refund: claim?.survivor ? 'survivor' : 'own',
      eligibility: c.eligibility,
      source: sourceOf({ ...c.source, ...corrected }),
    });
    out.push(lead(all[0], firstClaim));
    if (second) out.push(lead(second, second.claim));
  }
  return out.sort(
    (a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id)
  );
}

// ----------------------------------------------------------------- figures

export interface LeadTotal {
  period: Period;
  count: number;
  previousCount: number | null;
  change: Change;
}

export type EligibilityCounts = Record<Eligibility, number> & {
  total: number;
};

export interface SourceDetail extends EligibilityCounts {
  key: string;
  label: string;
}

export interface SourceGroup extends EligibilityCounts {
  key: string;
  kind: SourceKind;
  label: string;
  previousTotal: number | null;
  change: Change;
  /** Channels and placements, or campaigns. */
  details: SourceDetail[];
}

/** First lead on record; before it a period is absent, not zero. */
export const recordedSince = (leads: Lead[]): LocalTime | null =>
  leads.length ? leads[leads.length - 1].at : null;

const hasRecords = (leads: Lead[], p: Period) => {
  const since = recordedSince(leads);
  return !!since && since < p.previous.to;
};

export function leadTotal(leads: Lead[], period: Period): LeadTotal {
  const count = leads.filter((l) => within(l.at, period.current)).length;
  const previousCount = hasRecords(leads, period)
    ? leads.filter((l) => within(l.at, period.previous)).length
    : null;
  return {
    period,
    count,
    previousCount,
    change: changeOf(count, previousCount),
  };
}

function counts(leads: Lead[]): EligibilityCounts {
  const out = { total: leads.length } as EligibilityCounts;
  for (const e of ELIGIBILITIES)
    out[e] = leads.filter((l) => l.eligibility === e).length;
  return out;
}

const KIND_ORDER: SourceKind[] = ['affiliate', 'paid', 'other', 'unknown'];

const groupBy = <T>(rows: T[], key: (r: T) => string) => {
  const map = new Map<string, T[]>();
  for (const r of rows) {
    const list = map.get(key(r));
    if (list) list.push(r);
    else map.set(key(r), [r]);
  }
  return map;
};

/** Affiliates first, then paid, other and unknown sources; largest first. */
export function sourceGroups(leads: Lead[], period: Period): SourceGroup[] {
  const now = groupBy(
    leads.filter((l) => within(l.at, period.current)),
    (l) => l.source.key
  );
  const before = groupBy(
    leads.filter((l) => within(l.at, period.previous)),
    (l) => l.source.key
  );
  const recorded = hasRecords(leads, period);
  return [...new Set([...now.keys(), ...before.keys()])]
    .map((key): SourceGroup => {
      const rows = now.get(key) ?? [];
      const earlier = before.get(key) ?? [];
      const { kind, label } = (rows[0] ?? earlier[0]).source;
      const previousTotal = recorded ? earlier.length : null;
      return {
        key,
        kind,
        label,
        ...counts(rows),
        previousTotal,
        change: changeOf(rows.length, previousTotal),
        details: [...groupBy(rows, (l) => l.source.detailKey)]
          .map(([detail, own]) => ({
            key: detail,
            label: own[0].source.detailLabel,
            ...counts(own),
          }))
          .sort((a, b) => b.total - a.total || a.label.localeCompare(b.label)),
      };
    })
    .sort(
      (a, b) =>
        KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
        b.total - a.total ||
        a.label.localeCompare(b.label)
    );
}

/** All affiliates together. */
export function affiliateTotals(groups: SourceGroup[]): EligibilityCounts {
  const own = groups.filter((g) => g.kind === 'affiliate');
  const add = (key: Eligibility | 'total') =>
    own.reduce((s, g) => s + g[key], 0);
  const out = { total: add('total') } as EligibilityCounts;
  for (const e of ELIGIBILITIES) out[e] = add(e);
  return out;
}

export interface LeadFilter {
  source?: string;
  detail?: string;
  /** Every affiliate, whichever it is. */
  affiliates?: boolean;
  eligibility?: Eligibility;
}

export const matching = (leads: Lead[], period: Period, f: LeadFilter) =>
  leads.filter(
    (l) =>
      within(l.at, period.current) &&
      (!f.source || l.source.key === f.source) &&
      (!f.detail || l.source.detailKey === f.detail) &&
      (!f.affiliates || l.source.kind === 'affiliate') &&
      (!f.eligibility || l.eligibility === f.eligibility)
  );

export const leadPage = (
  leads: Lead[],
  period: Period,
  f: LeadFilter,
  page: number
): Page<Lead> => pageOf(matching(leads, period, f), page);
