import type {
  CountedEvent,
  PartnerLinkKind,
  PartnerTermsRow,
  TermsChange,
  TermsGap,
  TermsView,
} from './partner-register-api';

/** Wording and small rules of the Partners page. Pure; tested in the backend. */

export const KINDS = {
  paid: 'Paid partner',
  track: 'Counted only, no commission',
  manual: 'Credited by staff',
} as const;

export const LINK_KINDS: Record<PartnerLinkKind, string> = {
  entry_path: 'Link on our site',
  placement: 'Widget placement beginning with',
  utm_source_medium: 'Source with medium',
  utm_source: 'Source',
  landing_page: 'Partner page',
  referrer_domain: 'Website',
};

export const EVENTS: Record<CountedEvent, string> = {
  qualified_lead: 'A qualified enquiry',
  order: 'An order',
  refund_completed: 'A refund the client confirmed',
};

const GAPS: Record<TermsGap, string> = {
  terms: 'no terms entered',
  rate: 'rate',
  counted_event: 'what counts',
  start_date: 'start date',
};

type Rate = Pick<PartnerTermsRow, 'ratePercent' | 'rateEur'>;

export function rateText(t: Rate): string | null {
  if (t.ratePercent)
    return `${t.ratePercent.replace(/\.?0+$/, '')}% of our service fee without VAT`;
  if (t.rateEur) return `€${t.rateEur}`;
  return null;
}

/** Never a rate that nobody entered. */
export function termsText(t: TermsView): string {
  if (t.status === 'not_paid') return 'Counted only';
  if (t.status === 'missing')
    return `Terms missing: ${t.missing.map((m) => GAPS[m]).join(', ')}`;
  return [rateText(t), t.countedEvent && EVENTS[t.countedEvent]]
    .filter(Boolean)
    .join(' · ');
}

/** One line for each part of the quarter with terms of its own. */
export function termsLines(
  periods: { from: string; to: string; terms: TermsView }[],
  date: (day: string) => string
): { text: string; missing: boolean }[] {
  return periods.map((p) => ({
    text:
      periods.length > 1
        ? `${date(p.from)} to ${date(p.to)}: ${termsText(p.terms)}`
        : termsText(p.terms),
    missing: p.terms.status === 'missing',
  }));
}

/** "Terms from 1 Jan 2026 (€99 · An order) were entered on …". */
export function termsChangeText(
  c: TermsChange,
  date: (day: string) => string
): string {
  const start = c.terms.startsOn ? ` from ${date(c.terms.startsOn)}` : '';
  const place = c.placement ? ` for ${c.placement}` : '';
  const what = [
    rateText(c.terms),
    c.terms.countedEvent && EVENTS[c.terms.countedEvent],
  ]
    .filter(Boolean)
    .join(' · ');
  return `Terms${place}${start}${what ? ` (${what})` : ''} were ${
    c.action === 'added' ? 'entered' : 'withdrawn'
  } on ${date(c.at)} by ${c.by ?? 'an unknown person'}. Reason: ${c.reason ?? 'none given'}`;
}

/** The version that applies today, per placement; others are history. */
export function termsState(
  row: PartnerTermsRow,
  all: PartnerTermsRow[],
  today: string
): 'withdrawn' | 'no start date' | 'from later' | 'current' | 'earlier' {
  if (row.withdrawnAt) return 'withdrawn';
  if (!row.startsOn) return 'no start date';
  if (row.startsOn > today) return 'from later';
  const newer = all.some(
    (t) =>
      t.id !== row.id &&
      !t.withdrawnAt &&
      t.placement === row.placement &&
      !!t.startsOn &&
      t.startsOn <= today &&
      (t.startsOn > row.startsOn! ||
        (t.startsOn === row.startsOn && t.createdAt > row.createdAt))
  );
  return newer ? 'earlier' : 'current';
}

/** "2026-Q4" and the seven quarters before it. */
export function recentQuarters(today: string, count = 8): string[] {
  const [year, month] = today.split('-').map(Number);
  const n = year * 4 + Math.ceil(month / 3) - 1;
  return Array.from({ length: count }, (_, i) => {
    const q = n - i;
    return `${Math.floor(q / 4)}-Q${(q % 4) + 1}`;
  });
}

/** Short name for a new partner: small letters and digits. */
export const shortName = (label: string): string =>
  label
    .normalize('NFD')
    .replace(/[^A-Za-z0-9]/g, '')
    .toLowerCase()
    .replace(/^\d+/, '')
    .slice(0, 40);

export const SIGNAL_RESULTS: Record<string, string> = {
  applied: 'this is the introduction that counts',
  replaced: 'better documented, so it took the place of the other one',
  earlier_date: 'same partner, the earlier day counts',
  same: 'same partner, nothing changed',
  website_only: 'only the website the visitor came from, does not count',
  later: 'later, does not count',
  after_order: 'after the order, does not count',
  conflict: 'in question, for a manager to decide',
};

export const MILESTONES: Record<string, string> = {
  enquiry: 'First enquiry or reminder',
  account: 'Account',
  order: 'Order',
  certified_id: 'Certified ID form (A1002) received',
  file_complete: 'File complete, with originals',
  filed: 'Sent to the pension office',
  outcome: 'Decision',
  client_receipt: 'Client confirmed the money',
};

export const SOURCE_RESULTS = {
  match: 'Agrees',
  differs: 'Differs',
  undecidable: 'Cannot be decided',
} as const;
