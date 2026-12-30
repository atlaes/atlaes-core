/**
 * What the Employers screens show and send, apart from React. Tested in
 * packages/functions/src/utils/employer-rules.test.ts (this app has no test
 * runner), so import types only.
 */
import type {
  Employer,
  EmployerFields,
  EmployerHistoryEntry,
  EmployerKind,
  EmployerListRow,
  EmployerScheme,
  EmployerEvidence,
  EvidenceFields,
  EvidenceStatus,
  ImportAction,
  ImportResult,
  ImportRow,
} from './employers-api';

export const KIND_LABELS: Record<EmployerKind, string> = {
  private_company: 'Private company',
  university_research: 'University or research',
  government: 'Government',
  municipal: 'Municipal',
  church: 'Church',
  healthcare: 'Healthcare',
  performing_arts: 'Performing arts',
};

export const SCHEME_LABELS: Record<EmployerScheme, string> = {
  vbl: 'VBL',
  zvk: 'ZVK',
  vddb: 'VddB',
  vddko: 'VddKO',
  company_pension: 'Company pension (private)',
  other: 'Other scheme',
};

export const STATUS_LABELS: Record<EvidenceStatus, string> = {
  observed: 'Observed',
  confirmed: 'Confirmed',
};

export const IMPORT_LABELS: Record<ImportAction, string> = {
  new: 'New',
  updated: 'Changed',
  attached: 'Id attached',
  unchanged: 'No change',
  kept: 'Kept as corrected by staff',
  skipped: 'Left out',
};

export interface EmployerFilters {
  q: string;
  kind: string;
  shown: string;
  evidence: string;
}

export const NO_FILTERS: EmployerFilters = {
  q: '',
  kind: '',
  shown: 'active',
  evidence: '',
};

/** Query of the list; empty choices are left out. */
export function listParams(
  f: EmployerFilters,
  page: number
): Record<string, string | number> {
  const chosen = Object.entries({ ...f, q: f.q.trim() }).filter(([, v]) => v);
  return { ...Object.fromEntries(chosen), page };
}

export interface EmployerForm {
  name: string;
  city: string;
  /** One other name per line. */
  aliases: string;
  kind: string;
  isActive: boolean;
}

export function toForm(e?: Employer): EmployerForm {
  return {
    name: e?.name ?? '',
    city: e?.city ?? '',
    aliases: (e?.aliases ?? []).join('\n'),
    kind: e?.kind ?? '',
    isActive: e?.isActive ?? true,
  };
}

export function fromForm(f: EmployerForm): EmployerFields {
  return {
    name: f.name.trim(),
    city: f.city.trim() || null,
    aliases: f.aliases
      .split('\n')
      .map((a) => a.trim())
      .filter(Boolean),
    kind: (f.kind || null) as EmployerKind | null,
    isActive: f.isActive,
  };
}

export function formChanged(f: EmployerForm, e: Employer): boolean {
  return JSON.stringify(fromForm(f)) !== JSON.stringify(fromForm(toForm(e)));
}

/** Source and date are required; today is the latest date. */
export function evidenceReady(f: EvidenceFields, today: string): boolean {
  return !!f.source.trim() && !!f.verifiedOn && f.verifiedOn <= today;
}

/** "VBL (confirmed), ZVK (observed)", a scheme once, confirmed first. */
export function evidenceSummary(evidence: EmployerListRow['evidence']): string {
  const best = new Map<EmployerScheme, EvidenceStatus>();
  for (const e of evidence)
    if (best.get(e.scheme) !== 'confirmed') best.set(e.scheme, e.status);
  return Array.from(best)
    .map(([s, status]) => `${SCHEME_LABELS[s]} (${status})`)
    .join(', ');
}

type Entry = {
  name?: string;
  city?: string | null;
  aliases?: string[];
  kind?: string | null;
  isActive?: boolean;
};

const text = (value: unknown) =>
  (Array.isArray(value) ? value.join(', ') : String(value ?? '')) || 'none';

function changes(before: Entry, after: Entry): string {
  const lines: string[] = [];
  const line = (label: string, a: unknown, b: unknown) => {
    if (text(a) !== text(b)) lines.push(`${label}: ${text(a)} → ${text(b)}`);
  };
  const kind = (k?: string | null) => KIND_LABELS[k as EmployerKind] ?? k;
  line('Name', before.name, after.name);
  line('City', before.city, after.city);
  line('Other names', before.aliases, after.aliases);
  line('Type', kind(before.kind), kind(after.kind));
  if (before.isActive !== after.isActive)
    lines.push(after.isActive ? 'Shown again' : 'Hidden from suggestions');
  return lines.join('; ');
}

/** One line of the history. */
export function historyText(h: EmployerHistoryEntry): string {
  const d = (h.details ?? {}) as {
    before?: Entry;
    after?: Entry;
    scheme?: EmployerScheme;
    status?: EvidenceStatus;
    reason?: string;
  };
  const scheme = d.scheme ? SCHEME_LABELS[d.scheme] : 'Scheme';
  switch (h.action) {
    case 'employer_added':
      return 'Added';
    case 'employer_import_added':
      return 'Added by an import';
    case 'employer_changed':
      return changes(d.before ?? {}, d.after ?? {}) || 'Changed';
    case 'employer_import_changed':
      return `Import: ${changes(d.before ?? {}, d.after ?? {}) || 'changed'}`;
    case 'employer_evidence_added':
      return `Evidence added: ${scheme}${d.status ? ` (${d.status})` : ''}`;
    case 'employer_evidence_withdrawn':
      return `Evidence withdrawn: ${scheme}. ${d.reason ?? ''}`.trim();
    default:
      return h.action.replace(/_/g, ' ');
  }
}

/** The import button: only after a dry run that has something to write. */
export function canImport(preview: ImportResult | null): boolean {
  return (
    !!preview?.dryRun &&
    (preview.counts.new + preview.counts.updated > 0 ||
      preview.rows.some((r) => r.adoptsSeedId))
  );
}

/** What the import does with a row, the id it attaches included. */
export function importRowLabel(r: ImportRow): string {
  return r.adoptsSeedId && r.action !== 'attached'
    ? `${IMPORT_LABELS[r.action]}, id attached`
    : IMPORT_LABELS[r.action];
}

/** Rows worth a look first; those that only get their id come last. */
export function importRowsToShow(rows: ImportRow[]): ImportRow[] {
  return [
    ...rows.filter((r) => r.action !== 'unchanged' && r.action !== 'attached'),
    ...rows.filter((r) => r.action === 'attached'),
  ];
}

/** "Payslip, checked on 05.01.2027 by Ada Example". */
export function evidenceCheckedText(
  e: EmployerEvidence,
  formatDate: (day: string) => string
): string {
  return `${e.source}, checked on ${formatDate(e.verifiedOn)} by ${e.recordedBy ?? 'a former staff member'}`;
}

/** "Withdrawn on 06.01.2027 by Ada Example: wrong company". */
export function evidenceWithdrawnText(
  e: EmployerEvidence,
  formatDate: (day: string) => string
): string | null {
  return e.withdrawnAt
    ? `Withdrawn on ${formatDate(e.withdrawnAt)} by ${e.withdrawnBy ?? 'a former staff member'}: ${e.withdrawnReason ?? ''}`
    : null;
}
