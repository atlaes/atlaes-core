/**
 * From the eligibility check's form to the answers its rules decide on. One
 * derivation for every visitor: answers from a link go through it like typed
 * ones. Pure functions, no UI.
 */
import type {
  EligibilityFormData,
  EstimateFields,
} from '@/hooks/useEligibilityCheck';
import {
  formatMonth,
  monthIndex,
  visibleQuestions,
  type EligibilityAnswers,
  type GermanMonthsAnswer,
  type YearMonth,
} from '@/lib/eligibility-rules';
import { monthSpan, salaryInDm } from '@/lib/refund-estimate';

export const monthsBucket = (months: number): GermanMonthsAnswer =>
  months >= 60 ? '60plus' : 'lt60';

export function toYearMonth(month: string, year: string): YearMonth | null {
  const m = Number(month);
  const y = Number(year);
  if (!m || !y || m < 1 || m > 12) return null;
  return { year: y, month: m };
}

const salaryIsDm = (f: EligibilityFormData): boolean => {
  const last = toYearMonth(f.lastContributionMonth, f.lastContributionYear);
  return !!last && salaryInDm(last);
};

/**
 * The form after a changed answer. A salary typed in one currency is not one
 * in the other: when the dates turn the field from euros to Deutsche Mark or
 * back, it is emptied (handover 30 Dec 2026), also while the dates do not
 * fit together yet.
 *
 * A month count the visitor lowered belongs to the period it was lowered
 * for: when one of that period's dates changes, the count follows the new
 * dates again, so that no result rests on a count from other dates. A count
 * that came before any period was entered (a link) is kept.
 */
const PERIOD = [
  'firstContributionMonth',
  'firstContributionYear',
  'lastContributionMonth',
  'lastContributionYear',
] as const;

const hasPeriod = (f: EligibilityFormData): boolean =>
  !!toYearMonth(f.firstContributionMonth, f.firstContributionYear) &&
  !!toYearMonth(f.lastContributionMonth, f.lastContributionYear);

export function withAnswers(
  prev: EligibilityFormData,
  data: Partial<EligibilityFormData>
): EligibilityFormData {
  let next = { ...prev, ...data };
  if (data.salary === undefined && salaryIsDm(prev) !== salaryIsDm(next))
    next = { ...next, salary: '' };
  if (
    prev.monthsEdited &&
    data.contributionMonths === undefined &&
    data.monthsEdited === undefined &&
    hasPeriod(prev) &&
    PERIOD.some((k) => prev[k] !== next[k])
  )
    next = { ...next, contributionMonths: '', monthsEdited: false };
  return next;
}

/** Brief § 3: the Months field and its validation. */
export function estimateFieldsOf(
  f: EligibilityFormData,
  last: YearMonth | null
): EstimateFields {
  const first = toYearMonth(f.firstContributionMonth, f.firstContributionYear);
  const firstAfterLast =
    !!first && !!last && monthIndex(first) > monthIndex(last);
  const span = first && last && !firstAfterLast ? monthSpan(first, last) : 0;
  const monthsValue = f.monthsEdited
    ? f.contributionMonths
    : span > 0
      ? String(span)
      : '';
  const trimmed = monthsValue.trim();
  const n = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
  const months = Number.isInteger(n) && n >= 1 ? n : null;
  let monthsError: string | null = null;
  if (span > 0 && months !== null && months > span && first && last) {
    monthsError = `That is more months than fit between ${formatMonth(first)} and ${formatMonth(last)} — check the dates or lower the number.`;
  } else if (span > 0 && trimmed !== '' && months === null) {
    monthsError = 'Please enter a whole number of months (at least 1).';
  }
  const salary = Number(f.salary.replace(/,/g, ''));
  const valid =
    span > 0 &&
    months !== null &&
    months <= span &&
    Number.isFinite(salary) &&
    salary > 0 &&
    // Empty after a link that does not say: the visitor chooses.
    f.region !== '';
  return {
    first,
    last,
    span,
    monthsValue,
    months,
    salaryDm: !!last && salaryInDm(last),
    firstError:
      firstAfterLast && last
        ? `The first month must be on or before your last month (${formatMonth(last)}).`
        : null,
    monthsError,
    valid,
  };
}

/**
 * The rule engine's answers; those to questions not shown do not count.
 * `counted`: where a number of months decides the 60-month question (the
 * Months field of the estimate screen, the old calculator's jobs) instead of
 * the radio on the work screen; `always` keeps it when it is not asked.
 */
export function checkAnswers(
  f: EligibilityFormData,
  last: YearMonth | null,
  counted: { months: number | null; always?: boolean } | null
): EligibilityAnswers {
  const a: EligibilityAnswers = {
    citizenship: f.citizenship,
    secondCitizenship:
      f.showSecondCitizenship && f.secondCitizenship
        ? f.secondCitizenship
        : null,
    residence: f.residence,
    lastContribution: last,
    localPension: f.localPension || null,
    localPensionEnd: toYearMonth(f.localPensionEndMonth, f.localPensionEndYear),
    germanMonths: !counted
      ? f.germanMonths || null
      : counted.months === null
        ? null
        : monthsBucket(counted.months),
  };
  const v = visibleQuestions(a);
  if (!v.localPension) a.localPension = null;
  if (!v.localPensionEnd) a.localPensionEnd = null;
  if (!v.germanMonths && !counted?.always) a.germanMonths = null;
  return a;
}
