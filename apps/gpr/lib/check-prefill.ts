/**
 * Answers a link can hand to the eligibility check (`/check/3-step`,
 * `/refund-calculator`): the home page's hero card and partner widgets
 * (task 173, Johannes 29 Dec 2026). Pure functions, no UI.
 *
 *   citizenship         ISO code or English country name
 *   residence           ISO code or English country name
 *   second_citizenship  ISO code or name; anything else (`none`) = left out.
 *                       Used only with a valid citizenship and residence.
 *   last_month          YYYY-MM, last month of German contributions
 *   german_months       lt60 | 60plus | a whole number of months
 *   local_pension       no | yes-currently | not-any-more
 *   local_pension_end   YYYY-MM
 * Calculator mode only:
 *   first_month         YYYY-MM, first month of German contributions
 *   region              west | east; asked when left out
 *   income              last monthly gross salary, digits (1234 or 1234.50)
 *
 * A value that is unknown, malformed or in the future is dropped, and its
 * question is asked as usual. A link only fills in the form: the visitor sees
 * the answers, can change them, and the rules decide on the form.
 */
import type { EligibilityFormData } from '@/hooks/useEligibilityCheck';
import { monthsBucket } from '@/lib/check-answers';
import { countryByCode, resolveCountry } from '@/lib/country-search';
import {
  countryBlock,
  currentMonth,
  monthIndex,
  secondCitizenshipCouldHelp,
  type EligibilityAnswers,
  type GermanMonthsAnswer,
  type LocalPensionAnswer,
  type YearMonth,
} from '@/lib/eligibility-rules';
import { FIRST_TABLE_YEAR } from '@/lib/refund-estimate';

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

/** The answers above, by their name in the address. */
const ANSWER_PARAMS = new Set([
  'citizenship',
  'residence',
  'second_citizenship',
  'last_month',
  'german_months',
  'local_pension',
  'local_pension_end',
  'first_month',
  'region',
  'income',
]);

/**
 * The query string without the visitor's answers, which do not stay in the
 * address once they are read (handover v1.2 ch. 12). The rest is kept as it
 * was written: `mode`, the partner and the campaign values are read later.
 */
export function withoutAnswers(search: string): string {
  const kept = search
    .replace(/^\?/, '')
    .split('&')
    .filter((pair) => {
      const [key] = Array.from(new URLSearchParams(pair).keys());
      return key !== undefined && !ANSWER_PARAMS.has(key);
    });
  return kept.length ? '?' + kept.join('&') : '';
}

/** The form values a link carries; empty when it carries none. */
export type CheckPrefill = Partial<EligibilityFormData>;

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

/** The form values a link's query string carries. */
export function parseCheckPrefill(
  search: string,
  now: Date = new Date()
): CheckPrefill {
  const params = new URLSearchParams(search);
  const get = (key: string) => (params.get(key) || '').trim();
  const form: CheckPrefill = {};

  const citizenship = country(get('citizenship'));
  if (citizenship) form.citizenship = citizenship;
  const residence = country(get('residence'));
  if (residence) form.residence = residence;

  // The country screen does not show it, so without both countries it is
  // left to the visitor.
  const second = country(get('second_citizenship'));
  if (second && citizenship && residence && second !== citizenship) {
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

  // West is preselected for a visitor who types; a link that does not say
  // leaves the question open.
  if (Object.keys(form).length && !form.region) form.region = '';
  return form;
}

/**
 * The screen a link with both countries opens on; `now` is what the form says
 * by then. A link fills answers in but does not confirm them, so everything
 * beyond the two countries is shown once, filled in, on the work screen (and the
 * estimate screen after it), and the visitor's Next decides. Only countries
 * that are refused on their own go to the result, as typed ones do. A country
 * the visitor changed since keeps them where they are. So does a refusal that
 * a second citizenship could change while the link names none: the country
 * screen then asks for it.
 */
export function openingStep(
  link: CheckPrefill,
  now: EligibilityAnswers
): 'countries' | 'work' | 'result' {
  const { citizenship, residence } = now;
  if (!citizenship || !residence) return 'countries';
  if (citizenship !== link.citizenship || residence !== link.residence)
    return 'countries';
  // With a second citizenship the same countries can be fine (India).
  const { secondCitizenship } = link;
  if (secondCitizenshipCouldHelp({ citizenship, residence, secondCitizenship }))
    return 'countries';
  return countryBlock({ citizenship, residence }) &&
    countryBlock({ citizenship, residence, secondCitizenship })
    ? 'result'
    : 'work';
}

/** The link's second citizenship, for the work screen, which shows it. */
export function secondFromLink(
  link: CheckPrefill,
  now: Pick<
    EligibilityFormData,
    'citizenship' | 'residence' | 'secondCitizenship'
  >
): CheckPrefill {
  return link.secondCitizenship &&
    !now.secondCitizenship &&
    now.citizenship === link.citizenship &&
    now.residence === link.residence
    ? {
        secondCitizenship: link.secondCitizenship,
        showSecondCitizenship: true,
      }
    : {};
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
