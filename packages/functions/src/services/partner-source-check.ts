/**
 * Checks a list of old sources against the rules of today (launch task 140):
 * for every row, the partner the platform would credit next to the one the
 * list names. Stores nothing and changes no credit.
 *
 * The headers are matched loosely, because the list comes from outside.
 */

import {
  knownPartnerId,
  partnerDef,
  resolveAttribution,
  type AttributionTouch,
} from './partner-attribution';
import { partnerRegister } from './partner-register';
import { parseCsv } from './statement-import/csv';

const COLUMNS = {
  partner: ['partner', 'expected partner', 'partner id', 'publisher'],
  placement: ['placement', 'expected placement', 'placement id'],
  entryPath: ['entry path', 'wix path', 'old path', 'redirect', 'route'],
  utmSource: ['utm source', 'source', 'source value', 'raw source'],
  utmMedium: ['utm medium', 'medium'],
  landingPage: ['landing page', 'landing path', 'landing', 'page', 'url'],
  referrer: [
    'referrer',
    'referring domain',
    'referrer domain',
    'domain',
    'website',
    'host',
  ],
} as const;
type Column = keyof typeof COLUMNS;
const EVIDENCE: Column[] = [
  'entryPath',
  'utmSource',
  'landingPage',
  'referrer',
];

export type SourceCheckResult =
  | 'match'
  | 'differs'
  /** The list or the register does not say enough. */
  | 'undecidable';

export interface SourceCheckRow {
  /** Line in the file, the header is 1. */
  row: number;
  /** What was looked up. */
  evidence: string;
  /** As the list has it. */
  expected: string;
  expectedPlacement: string;
  found: string | null;
  foundPlacement: string | null;
  matchedBy: string | null;
  /** Credited from the website alone: no commission. */
  websiteOnly: boolean;
  result: SourceCheckResult;
  notes: string[];
}

export interface SourceCheck {
  columns: Partial<Record<Column, string>>;
  counts: Record<SourceCheckResult | 'websiteOnly' | 'total', number>;
  rows: SourceCheckRow[];
}

export class SourceListError extends Error {}

export const SOURCE_ROWS_MAX = 5000;

const headerKey = (h: string) =>
  h
    .toLowerCase()
    .replace(/\(.*?\)/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Words for "nobody is credited". */
const NOBODY =
  /^(-|–|—|none|no partner|not a partner|nobody|unassigned|ignore|ignored|exclude|excluded|external|internal|own|test|n\/a)$/i;

const nameKey = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, '');

function partnerNamed(text: string): string | null {
  const key = nameKey(text);
  return (
    knownPartnerId(text) ??
    knownPartnerId(key) ??
    partnerRegister().partners.find((p) => nameKey(p.label) === key)?.id ??
    null
  );
}

/** A cell with a whole address gives its path, tags and host. */
function urlOf(value: string): URL | null {
  if (!/^https?:\/\//i.test(value) && !value.includes('?')) return null;
  try {
    return new URL(value, 'https://www.germanypensionrefund.com');
  } catch {
    return null;
  }
}

export function checkSourceList(csv: string): SourceCheck {
  const table = parseCsv(csv);
  const at = table.findIndex((r) => r.some((c) => c.trim()));
  const header = (table[at] ?? []).map((h) => h.trim());
  const keys = header.map(headerKey);
  const index = {} as Record<Column, number>;
  const columns: SourceCheck['columns'] = {};
  for (const [column, names] of Object.entries(COLUMNS) as [
    Column,
    readonly string[],
  ][]) {
    // The first name in the list that the file has.
    const name = names.find((n) => keys.includes(n));
    index[column] = name ? keys.indexOf(name) : -1;
    if (name) columns[column] = header[index[column]];
  }
  if (index.partner < 0 || !EVIDENCE.some((c) => index[c] >= 0))
    throw new SourceListError(
      `The list needs a column "Partner" and at least one of "Entry path", "UTM source", "Landing page" or "Referrer". Found: ${
        header.filter(Boolean).slice(0, 30).join(', ') || 'nothing'
      }.`
    );
  if (table.length - at - 1 > SOURCE_ROWS_MAX)
    throw new SourceListError(
      `The list has more than ${SOURCE_ROWS_MAX} rows.`
    );

  const rows: SourceCheckRow[] = [];
  table.slice(at + 1).forEach((cells, i) => {
    if (!cells.some((c) => c.trim())) return;
    const cell = (c: Column) =>
      index[c] < 0 ? '' : (cells[index[c]] ?? '').trim();
    const touch: AttributionTouch = {
      entryPath: cell('entryPath') || null,
      utmSource: cell('utmSource') || null,
      utmMedium: cell('utmMedium') || null,
      landingPage: cell('landingPage') || null,
      referrer: cell('referrer') || null,
    };
    for (const c of ['entryPath', 'landingPage'] as const) {
      const url = urlOf(cell(c));
      if (!url) continue;
      touch[c] = url.pathname;
      touch.utmSource ??= url.searchParams.get('utm_source');
      touch.utmMedium ??= url.searchParams.get('utm_medium');
    }
    const expected = cell('partner');
    const expectedPlacement = cell('placement');
    const nobody = NOBODY.test(expected);
    const wanted = nobody ? null : partnerNamed(expected);
    const hasEvidence = EVIDENCE.some((c) => touch[c as keyof typeof touch]);
    const r = resolveAttribution(hasEvidence ? [touch] : []);
    const notes = [...r.review];
    if (r.excluded) notes.push('Test traffic, never credited');

    let result: SourceCheckResult;
    if (!hasEvidence || !expected || (!nobody && !wanted)) {
      result = 'undecidable';
      notes.push(
        !hasEvidence
          ? 'The row has no source, link or website to look up'
          : !expected
            ? 'The row names no partner'
            : `Not in the partner register: ${expected.slice(0, 100)}`
      );
    } else if (r.partner !== wanted) result = 'differs';
    else {
      const other =
        !!wanted &&
        !!expectedPlacement &&
        nameKey(expectedPlacement) !== nameKey(r.placement ?? '');
      result = other ? 'differs' : 'match';
      if (other) notes.push('Right partner, other placement');
    }
    rows.push({
      row: at + i + 2,
      evidence: [
        touch.entryPath,
        [touch.utmSource, touch.utmMedium].filter(Boolean).join(' / '),
        touch.landingPage,
        touch.referrer,
      ]
        .filter(Boolean)
        .join(' · ')
        .slice(0, 300),
      expected,
      expectedPlacement,
      found: r.partner && (partnerDef(r.partner)?.label ?? r.partner),
      foundPlacement: r.placement,
      matchedBy: r.matchedBy,
      websiteOnly: r.matchedBy === 'referrer_domain',
      result,
      notes,
    });
  });
  if (!rows.length) throw new SourceListError('The list has no rows.');
  const count = (is: (r: SourceCheckRow) => boolean) => rows.filter(is).length;
  return {
    columns,
    counts: {
      total: rows.length,
      match: count((r) => r.result === 'match'),
      differs: count((r) => r.result === 'differs'),
      undecidable: count((r) => r.result === 'undecidable'),
      websiteOnly: count((r) => r.websiteOnly),
    },
    rows,
  };
}
