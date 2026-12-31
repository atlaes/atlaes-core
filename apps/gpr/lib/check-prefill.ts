/**
 * Answers a link can hand to the eligibility check (`/check/3-step`,
 * `/refund-calculator`): the home page's hero card and partner widgets
 * (task 173, Johannes 29 Dec 2026). Pure functions, no UI.
 *
 *   citizenship         ISO code or English country name
 *   residence           ISO code or English country name
 *   second_citizenship  ISO code or name, or `none`
 *   last_month          YYYY-MM, last month of German contributions
 *   german_months       lt60 | 60plus | a whole number of months
 *   local_pension       no | yes-currently | not-any-more
 *   local_pension_end   YYYY-MM
 * Calculator mode only:
 *   first_month         YYYY-MM, first month of German contributions
 *   region              west | east
 *   income              last monthly gross salary, digits (1234 or 1234.50)
 *
 * A value that is unknown, malformed or in the future is dropped, and its
 * question is asked as usual. A link only fills in the form: the visitor can
 * change every answer, and the rules decide on the form.
 */
import type { EligibilityFormData } from '@/hooks/useEligibilityCheck';
import { countryByCode, resolveCountry } from '@/lib/country-search';
import {
  blockReasonOf,
  countryBlock,
  currentMonth,
  isComplete,
  monthIndex,
  visibleQuestions,
  type EligibilityAnswers,
  type GermanMonthsAnswer,
  type LocalPensionAnswer,
  type YearMonth,
} from '@/lib/eligibility-rules';
import { FIRST_TABLE_YEAR } from '@/lib/refund-estimate';

/** `second_citizenship=none`: asked and answered, there is no second one. */
export const NO_SECOND_CITIZENSHIP = 'none';
/** First year of the check's year lists. */
const FIRST_YEAR = 1950;
/** The claim form's limit (50 years). */
export const MAX_CONTRIBUTION_MONTHS = 600;
const MAX_INCOME = 10_000_000;

const LOCAL_PENSION: LocalPensionAnswer[] = [
  'no',
  'yes-currently',
  'not-any-more',
];

export interface CheckPrefill {
  form: Partial<EligibilityFormData>;
  /** The link says whether there is a second citizenship. */
  secondCitizenshipKnown: boolean;
}

/** ISO code or country name/alias → ISO code of a listed country. */
function country(v: string): string | null {
  return (countryByCode(v.toUpperCase()) ?? resolveCountry(v))?.code ?? null;
}

function pastMonth(v: string, firstYear: number, now: Date): YearMonth | null {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(v);
  if (!m) return null;
  const ym = { year: Number(m[1]), month: Number(m[2]) };
  return ym.year >= firstYear && monthIndex(ym) <= monthIndex(currentMonth(now))
    ? ym
    : null;
}

/** A whole number of contribution months, or null. */
export function wholeMonths(v: string): number | null {
  const n = /^\d{1,3}$/.test(v.trim()) ? Number(v.trim()) : 0;
  return n >= 1 && n <= MAX_CONTRIBUTION_MONTHS ? n : null;
}

export const monthsBucket = (months: number): GermanMonthsAnswer =>
  months >= 60 ? '60plus' : 'lt60';

/** The form values a link's query string carries. */
export function parseCheckPrefill(
  search: string,
  now: Date = new Date()
): CheckPrefill {
  const params = new URLSearchParams(search);
  const get = (key: string) => (params.get(key) || '').trim();
  const form: Partial<EligibilityFormData> = {};

  const citizenship = country(get('citizenship'));
  if (citizenship) form.citizenship = citizenship;
  const residence = country(get('residence'));
  if (residence) form.residence = residence;

  const secondRaw = get('second_citizenship');
  const second = country(secondRaw);
  if (second && second !== citizenship) {
    form.secondCitizenship = second;
    form.showSecondCitizenship = true;
  }

  const last = pastMonth(get('last_month'), FIRST_YEAR, now);
  if (last) {
    form.lastContributionMonth = String(last.month);
    form.lastContributionYear = String(last.year);
  }

  const local = get('local_pension') as LocalPensionAnswer;
  if (LOCAL_PENSION.includes(local)) form.localPension = local;
  const localEnd = pastMonth(get('local_pension_end'), FIRST_YEAR, now);
  if (localEnd) {
    form.localPensionEndMonth = String(localEnd.month);
    form.localPensionEndYear = String(localEnd.year);
  }

  const german = get('german_months');
  const months = wholeMonths(german);
  if (months) {
    form.germanMonths = monthsBucket(months);
    form.contributionMonths = String(months);
    form.monthsEdited = true;
  } else if (german === 'lt60' || german === '60plus') {
    form.germanMonths = german;
  }

  const first = pastMonth(get('first_month'), FIRST_TABLE_YEAR, now);
  if (first) {
    form.firstContributionMonth = String(first.month);
    form.firstContributionYear = String(first.year);
  }
  const region = get('region');
  if (region === 'west' || region === 'east') form.region = region;
  const income = get('income');
  if (
    /^\d{1,8}(\.\d{1,2})?$/.test(income) &&
    Number(income) > 0 &&
    Number(income) <= MAX_INCOME
  )
    form.salary = income;

  return {
    form,
    secondCitizenshipKnown:
      !!second || secondRaw.toLowerCase() === NO_SECOND_CITIZENSHIP,
  };
}

const ym = (month?: string, year?: string): YearMonth | null =>
  month && year ? { month: Number(month), year: Number(year) } : null;

/** The rule engine's answers; those to questions not shown do not count. */
function answersOf(form: Partial<EligibilityFormData>): EligibilityAnswers {
  const a: EligibilityAnswers = {
    citizenship: form.citizenship || '',
    secondCitizenship: form.secondCitizenship || null,
    residence: form.residence || '',
    lastContribution: ym(form.lastContributionMonth, form.lastContributionYear),
    localPension: form.localPension || null,
    localPensionEnd: ym(form.localPensionEndMonth, form.localPensionEndYear),
    germanMonths: form.germanMonths || null,
  };
  const v = visibleQuestions(a);
  if (!v.localPension) a.localPension = null;
  if (!v.localPensionEnd) a.localPensionEnd = null;
  if (!v.germanMonths) a.germanMonths = null;
  return a;
}

export type OpeningStep =
  | { step: 'countries' | 'work' | 'estimate' }
  | {
      step: 'result';
      answers: EligibilityAnswers;
      /** The screen "Back" leads to. */
      from: 'countries' | 'work' | 'estimate';
    };

/**
 * The first screen with a question the link leaves open; the result when it
 * leaves none. A second citizenship can change the result, so without an
 * answer to it (`none` counts) the work screen, which asks for it, is shown.
 * `estimateValid`: the calculator's estimate screen is complete; null outside
 * calculator mode.
 */
export function openingStep(
  prefill: CheckPrefill,
  estimateValid: boolean | null
): OpeningStep {
  const { form } = prefill;
  if (!form.citizenship || !form.residence) return { step: 'countries' };
  const answers = answersOf(form);
  if (blockReasonOf(answers))
    return {
      step: 'result',
      answers,
      from: countryBlock(answers) ? 'countries' : 'work',
    };
  const calc = estimateValid !== null;
  // Calculator mode asks the months on its estimate screen.
  const workAnswers = calc
    ? { ...answers, germanMonths: 'lt60' as const }
    : answers;
  if (!prefill.secondCitizenshipKnown || !isComplete(workAnswers))
    return { step: 'work' };
  if (estimateValid === false) return { step: 'estimate' };
  return { step: 'result', answers, from: calc ? 'estimate' : 'work' };
}

/**
 * The exact months from the link, for the sign-up record: only while they
 * agree with the answer the visitor confirmed.
 */
export function confirmedMonths(
  form: Pick<EligibilityFormData, 'contributionMonths' | 'monthsEdited'>,
  answer: GermanMonthsAnswer | null | undefined
): number | null {
  const n = form.monthsEdited ? wholeMonths(form.contributionMonths) : null;
  return n && (!answer || monthsBucket(n) === answer) ? n : null;
}
