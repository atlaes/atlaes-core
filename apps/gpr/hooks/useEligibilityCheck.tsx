'use client';

/**
 * Eligibility flow state (`/check/3-step`, `/check/2-step`, and the
 * calculator's `/calculator/qualification`). The decision itself is
 * `lib/eligibility-rules.ts` (rule set GPR-ELIG-2026-11-10) and runs in
 * the browser; nothing is stored before account creation, the reminder
 * opt-in or the free-review submit.
 *
 * Steps (check flows): 0 countries · 1 work history · 2 result · 3 account.
 * Calculator mode ('calc', `/refund-calculator` and `?mode=calc`):
 *                      0 countries · 1 work history · 2 estimate · 3 result
 *                      · 4 account — the same rules, plus the refund
 *                      estimate (GPR_Calculator_Mode_Brief 2026-11-13 v1.1).
 * Legacy calculator:   0 countries · 1 result · 2 account (L and M come
 * from the old calculator's jobs, `/calculator/qualification`).
 */
import React, {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  ReactNode,
} from 'react';
import apiClient, { magicLinkErrorMessage } from '@/lib/api';
import {
  GPRFormData,
  JobData,
  MONTHS as CALC_MONTHS,
} from '@/hooks/useGPRCalculator';
import {
  captureAttribution,
  getAttribution,
  parseAttributionParams,
  type Attribution,
} from '@/lib/attribution';
import { countryByCode, resolveCountry } from '@/lib/country-search';
import {
  loadServiceExclusions,
  recordServiceExclusion,
  useServiceExclusions,
} from '@/lib/service-exclusions';
import {
  FIRST_TABLE_YEAR,
  estimateRefund,
  monthSpan,
  salaryInDm,
  type Estimate,
  type Region,
} from '@/lib/refund-estimate';
import {
  RULE_SET_ID,
  countryBlock,
  decide,
  formatMonth,
  isComplete,
  monthIndex,
  toFirstDayIso,
  toMonthString,
  visibleQuestions,
  type EligibilityAnswers,
  type EligibilityDecision,
  type GermanMonthsAnswer,
  type LocalPensionAnswer,
  type YearMonth,
} from '@/lib/eligibility-rules';

/**
 * 'calc' = calculator mode of the check (estimate screen + estimate-first
 * result); 'calculator' = the legacy flow behind the old jobs calculator.
 */
export type EligibilityFlowType = 'calculator' | 'calc' | '2-step' | '3-step';

/** Form state; countries are ISO codes, months '1'–'12', years 'YYYY'. */
export interface EligibilityFormData {
  citizenship: string;
  secondCitizenship: string;
  showSecondCitizenship: boolean;
  residence: string;
  lastContributionMonth: string;
  lastContributionYear: string;
  localPension: LocalPensionAnswer | '';
  localPensionEndMonth: string;
  localPensionEndYear: string;
  germanMonths: GermanMonthsAnswer | '';
  // Calculator mode, screen 3 "Your estimate"
  firstContributionMonth: string;
  firstContributionYear: string;
  /** As typed; only used once `monthsEdited` (auto = the span). */
  contributionMonths: string;
  monthsEdited: boolean;
  region: Region;
  salary: string;
}

/** Screen-3 state derived from the form (calculator mode). */
export interface EstimateFields {
  first: YearMonth | null;
  last: YearMonth | null;
  span: number;
  /** The Months field as shown (auto-filled span until edited). */
  monthsValue: string;
  /** Parsed months, null when not a whole number ≥ 1. */
  months: number | null;
  salaryDm: boolean;
  firstError: string | null;
  monthsError: string | null;
  valid: boolean;
}

/** Kept for GPRSessionContext; `isEligible` = result is not NOT_NOW. */
export interface EligibilityResult {
  isEligible: boolean;
  reasons: string[];
}

export type FlowStep = 'countries' | 'work' | 'estimate' | 'result' | 'account';

export interface ReviewInput {
  firstName: string;
  lastName: string;
  email: string;
  message: string;
  hp: string;
}

interface EligibilityContextType {
  currentStep: number;
  step: FlowStep;
  formData: EligibilityFormData;
  answers: EligibilityAnswers;
  decision: EligibilityDecision | null;
  flowType: EligibilityFlowType;
  /** Calculator mode only: screen-3 fields and the estimate. */
  estimateFields: EstimateFields;
  estimate: Estimate | null;
  /** Ordering hint for the country selects (never preselected). */
  geoCountry: string | null;
  attested: boolean;
  setAttested: (v: boolean) => void;
  showEmailModal: boolean;
  showEmailSentModal: boolean;
  submittedEmail: string;
  isSubmittingEmail: boolean;
  emailError: string | null;

  updateFormData: (data: Partial<EligibilityFormData>) => void;
  goToNextStep: () => void;
  goToPreviousStep: () => void;
  goToAccount: () => void;
  editAnswers: () => void;
  canProceed: () => boolean;
  resetForm: () => void;
  openEmailModal: () => void;
  closeEmailModal: () => void;
  submitEmail: (email: string) => Promise<void>;
  closeEmailSentModal: () => void;
  clearEmailError: () => void;
  submitReminder: (email: string) => Promise<void>;
  submitReview: (input: ReviewInput) => Promise<void>;
}

const EligibilityContext = createContext<EligibilityContextType | null>(null);

export const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export function getYears(): string[] {
  const currentYear = new Date().getFullYear();
  const years: string[] = [];
  for (let year = currentYear; year >= 1950; year--) {
    years.push(year.toString());
  }
  return years;
}

const initialFormData: EligibilityFormData = {
  citizenship: '',
  secondCitizenship: '',
  showSecondCitizenship: false,
  residence: '',
  lastContributionMonth: '',
  lastContributionYear: '',
  localPension: '',
  localPensionEndMonth: '',
  localPensionEndYear: '',
  germanMonths: '',
  firstContributionMonth: '',
  firstContributionYear: '',
  contributionMonths: '',
  monthsEdited: false,
  region: 'west',
  salary: '',
};

function toYearMonth(month: string, year: string): YearMonth | null {
  const m = Number(month);
  const y = Number(year);
  if (!m || !y || m < 1 || m > 12) return null;
  return { year: y, month: m };
}

/** A month after the current one cannot be a past contribution month. */
export function isFutureMonth(ym: YearMonth | null, now = new Date()) {
  if (!ym) return false;
  return ym.year * 12 + ym.month > now.getFullYear() * 12 + now.getMonth() + 1;
}

/** Years for the First-month select: the rate table starts in 1975. */
export function getFirstMonthYears(): string[] {
  return getYears().filter((y) => Number(y) >= FIRST_TABLE_YEAR);
}

/** Brief § 3: the Months field and its validation. */
function estimateFieldsOf(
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
    salary > 0;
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

/** Latest job end month + total months from the calculator. */
function calculatorFacts(calc: GPRFormData | null): {
  last: YearMonth | null;
  months: number | null;
} {
  if (!calc) return { last: null, months: null };
  let best: YearMonth | null = null;
  (calc.jobs || []).forEach((j: JobData) => {
    const m = CALC_MONTHS.indexOf(j.endMonth) + 1;
    const y = Number(j.endYear);
    if (!m || !y) return;
    if (!best || y * 12 + m > best.year * 12 + best.month) {
      best = { year: y, month: m };
    }
  });
  const months = calc.calculationResult
    ? calc.calculationResult.totalMonthsContributed
    : null;
  return { last: best, months };
}

/** URL prefill value (ISO code or a country name/alias) → ISO code. */
function prefillCode(v: string | null): string | null {
  if (!v) return null;
  const byCode = countryByCode(v.toUpperCase());
  if (byCode) return byCode.code;
  const byName = resolveCountry(v);
  return byName ? byName.code : null;
}

function attributionFields(a: Attribution | null) {
  if (!a) return {};
  return {
    referrer: a.referrer,
    landingPage: a.landingPage,
    utmSource: a.utmSource,
    utmMedium: a.utmMedium,
    utmCampaign: a.utmCampaign,
    utmTerm: a.utmTerm,
    utmContent: a.utmContent,
    gclid: a.gclid,
    fbclid: a.fbclid,
    via: a.via,
    partner: a.partner,
  };
}

/**
 * Browser-history entry of one flow step (user-flow checklist 7.2): every
 * step is its own entry, so the browser's Back and Forward move through
 * the steps instead of leaving the page. `depth` counts the flow entries
 * below this one; the page's own entry is depth 0. `path` keeps a pop on
 * another page's entry from moving this flow.
 */
interface FlowEntry {
  gprCheckStep: number;
  gprCheckDepth: number;
  gprCheckPath: string;
}

/**
 * The state for a new or replaced entry. It keeps the current entry's
 * Next.js keys (`__NA`, the router tree): the app router reloads the page
 * on Back to an entry without them, and on the first render its
 * history patch is not installed yet to copy them for us.
 */
function flowEntry(
  path: string,
  step: number,
  depth: number
): Record<string, unknown> & FlowEntry {
  const current = window.history.state;
  return {
    ...(current && typeof current === 'object' ? current : {}),
    gprCheckStep: step,
    gprCheckDepth: depth,
    gprCheckPath: path,
  };
}

function readFlowEntry(state: unknown, path: string): FlowEntry | null {
  if (!state || typeof state !== 'object') return null;
  const s = state as Partial<FlowEntry>;
  if (typeof s.gprCheckStep !== 'number' || s.gprCheckPath !== path) {
    return null;
  }
  return {
    gprCheckStep: s.gprCheckStep,
    gprCheckDepth: typeof s.gprCheckDepth === 'number' ? s.gprCheckDepth : 0,
    gprCheckPath: path,
  };
}

interface EligibilityProviderProps {
  children: ReactNode;
  flowType?: EligibilityFlowType;
  calculatorData?: GPRFormData | null;
  geoCountry?: string | null;
}

export function EligibilityProvider({
  children,
  flowType = 'calculator',
  calculatorData = null,
  geoCountry = null,
}: EligibilityProviderProps) {
  const [currentStep, setCurrentStep] = useState(0);
  const [formData, setFormData] =
    useState<EligibilityFormData>(initialFormData);
  const [decision, setDecision] = useState<EligibilityDecision | null>(null);
  const [attested, setAttested] = useState(false);
  const [attestedAt, setAttestedAt] = useState<string | null>(null);
  const [showEmailModal, setShowEmailModal] = useState(false);
  const [showEmailSentModal, setShowEmailSentModal] = useState(false);
  const [submittedEmail, setSubmittedEmail] = useState('');
  const [isSubmittingEmail, setIsSubmittingEmail] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);

  // Legacy jobs calculator (`/calculator/qualification`).
  const isCalc = flowType === 'calculator';
  // Calculator mode of the check (`/refund-calculator`, `?mode=calc`).
  const isEstimateMode = flowType === 'calc';
  const steps: FlowStep[] = useMemo(
    () =>
      isCalc
        ? ['countries', 'result', 'account']
        : isEstimateMode
          ? ['countries', 'work', 'estimate', 'result', 'account']
          : ['countries', 'work', 'result', 'account'],
    [isCalc, isEstimateMode]
  );
  const step = steps[Math.min(currentStep, steps.length - 1)];
  const resultIndex = steps.indexOf('result');
  // Where "Back" on the result screen returns to.
  const [resultFrom, setResultFrom] = useState(0);

  const updateFormData = useCallback((data: Partial<EligibilityFormData>) => {
    setFormData((prev) => ({ ...prev, ...data }));
  }, []);

  const setAttestedStamp = useCallback((v: boolean) => {
    setAttested(v);
    setAttestedAt(v ? new Date().toISOString() : null);
  }, []);

  // Prefill from the marketing hero card (?citizenship=…&residence=…):
  // step-1 answers are never re-asked. Codes and names are both accepted.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    // First-touch attribution for visitors who land on the funnel directly.
    captureAttribution();
    const params = new URLSearchParams(window.location.search);
    const citizenship = prefillCode(params.get('citizenship'));
    const residence = prefillCode(params.get('residence'));
    if (!citizenship && !residence) return;
    const patch: Partial<EligibilityFormData> = {};
    if (citizenship) patch.citizenship = citizenship;
    if (residence) patch.residence = residence;
    setFormData((prev) => ({ ...prev, ...patch }));
    if (citizenship && residence && !isCalc) {
      // The configured service exclusions decide too: wait for them (the
      // defaults apply if they cannot be loaded).
      void loadServiceExclusions().then(() => {
        const block = countryBlock({ citizenship, residence });
        if (block) {
          setDecision(decide({ citizenship, residence }));
          setCurrentStep(resultIndex);
        } else {
          setCurrentStep(1);
        }
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-render once the configured exclusion list is in.
  useServiceExclusions();

  // Count every check that ends on a service exclusion (anonymous).
  useEffect(() => {
    if (!decision || decision.blockReason !== 'service-excluded') return;
    recordServiceExclusion({
      citizenship: formData.citizenship,
      secondCitizenship: formData.showSecondCitizenship
        ? formData.secondCitizenship
        : null,
      residence: formData.residence,
      flow: flowType,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decision]);

  const calc = useMemo(() => calculatorFacts(calculatorData), [calculatorData]);

  const lastYm = useMemo(
    () =>
      isCalc
        ? calc.last
        : toYearMonth(
            formData.lastContributionMonth,
            formData.lastContributionYear
          ),
    [
      isCalc,
      calc,
      formData.lastContributionMonth,
      formData.lastContributionYear,
    ]
  );

  const estimateFields = useMemo(
    () => estimateFieldsOf(formData, lastYm),
    [formData, lastYm]
  );

  const answers: EligibilityAnswers = useMemo(() => {
    const a: EligibilityAnswers = {
      citizenship: formData.citizenship,
      secondCitizenship:
        formData.showSecondCitizenship && formData.secondCitizenship
          ? formData.secondCitizenship
          : null,
      residence: formData.residence,
      lastContribution: lastYm,
      localPension: formData.localPension || null,
      localPensionEnd: toYearMonth(
        formData.localPensionEndMonth,
        formData.localPensionEndYear
      ),
      germanMonths: isCalc
        ? calc.months === null
          ? null
          : calc.months >= 60
            ? '60plus'
            : 'lt60'
        : isEstimateMode
          ? // Calculator mode: the Months field decides (brief § 3).
            estimateFields.months === null
            ? null
            : estimateFields.months >= 60
              ? '60plus'
              : 'lt60'
          : formData.germanMonths || null,
    };
    // Answers to questions that are not shown do not count.
    const v = visibleQuestions(a);
    if (!v.localPension) a.localPension = null;
    if (!v.localPensionEnd) a.localPensionEnd = null;
    if (!v.germanMonths && !isCalc) a.germanMonths = null;
    return a;
  }, [formData, isCalc, isEstimateMode, calc, lastYm, estimateFields]);

  /**
   * Calculator mode asks M on screen 3, so screen 2 is complete and
   * decided without it: a stand-in "< 60" never blocks.
   */
  const screen2Answers: EligibilityAnswers = useMemo(
    () =>
      isEstimateMode ? { ...answers, germanMonths: 'lt60' as const } : answers,
    [answers, isEstimateMode]
  );

  const estimate: Estimate | null = useMemo(() => {
    if (!isEstimateMode || !estimateFields.valid) return null;
    const { first, last, months } = estimateFields;
    if (!first || !last || months === null) return null;
    return estimateRefund({
      first,
      last,
      months,
      region: formData.region,
      salary: Number(formData.salary.replace(/,/g, '')),
    });
  }, [isEstimateMode, estimateFields, formData.region, formData.salary]);

  const canProceed = useCallback((): boolean => {
    if (step === 'countries') {
      if (!formData.citizenship || !formData.residence) return false;
      if (!isCalc) return true;
      // Calculator flow: the local-pension question sits on this step.
      return isComplete(answers);
    }
    if (step === 'work') {
      if (isFutureMonth(answers.lastContribution ?? null)) return false;
      if (isFutureMonth(answers.localPensionEnd ?? null)) return false;
      return isComplete(screen2Answers);
    }
    if (step === 'estimate') {
      return estimateFields.valid && isComplete(answers);
    }
    return true;
  }, [step, formData, isCalc, answers, screen2Answers, estimateFields]);

  const goToNextStep = useCallback(() => {
    if (!canProceed()) return;
    if (step === 'countries') {
      // A blocked case goes straight to the result; nothing else is asked.
      if (countryBlock(answers) || isCalc) {
        setDecision(decide(answers));
        setResultFrom(0);
        setCurrentStep(resultIndex);
        return;
      }
    }
    if (step === 'work') {
      if (isEstimateMode) {
        // A blocking answer on screen 2 goes to the negative card; screen 3
        // is never shown to a blocked case (brief § 1).
        const d = decide(screen2Answers);
        if (d.result === 'NOT_NOW') {
          setDecision(d);
          setResultFrom(steps.indexOf('work'));
          setCurrentStep(resultIndex);
          return;
        }
        setCurrentStep(steps.indexOf('estimate'));
        return;
      }
      setDecision(decide(answers));
      setResultFrom(steps.indexOf('work'));
      setCurrentStep(resultIndex);
      return;
    }
    if (step === 'estimate') {
      setDecision(decide(answers));
      setResultFrom(steps.indexOf('estimate'));
      setCurrentStep(resultIndex);
      return;
    }
    setCurrentStep((prev) => Math.min(prev + 1, steps.length - 1));
  }, [
    canProceed,
    step,
    answers,
    screen2Answers,
    isCalc,
    isEstimateMode,
    resultIndex,
    steps,
  ]);

  // ── Browser history (checklist 7.2) ──────────────────────────────────
  // Each step change pushes an entry; Back/Forward restore its step. The
  // on-page Back and "Change my answers" walk the same history, so the
  // browser's buttons and the page's buttons never disagree.
  const stepRef = useRef(currentStep);
  stepRef.current = currentStep;
  const decisionRef = useRef(decision);
  decisionRef.current = decision;
  const citizenshipRef = useRef(formData.citizenship);
  citizenshipRef.current = formData.citizenship;
  // The step an on-page Back or rewind is heading for, until its popstate.
  const pendingPop = useRef<number | null>(null);
  const historyReady = useRef(false);
  const pathRef = useRef('');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!historyReady.current) {
      // The page's own entry; entries left from before a reload are
      // overwritten as the visitor moves on.
      historyReady.current = true;
      pathRef.current = window.location.pathname;
      window.history.replaceState(
        flowEntry(pathRef.current, currentStep, 0),
        ''
      );
      return;
    }
    if (pendingPop.current !== null) return;
    const entry = readFlowEntry(window.history.state, pathRef.current);
    if (entry && entry.gprCheckStep === currentStep) return;
    window.history.pushState(
      flowEntry(
        pathRef.current,
        currentStep,
        entry ? entry.gprCheckDepth + 1 : 0
      ),
      ''
    );
  }, [currentStep]);

  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const pending = pendingPop.current;
      pendingPop.current = null;
      const entry = readFlowEntry(e.state, pathRef.current);
      if (!entry) return;
      let target = Math.min(entry.gprCheckStep, steps.length - 1);
      if (pending !== null) {
        target = pending;
      } else if (target > 0 && !citizenshipRef.current) {
        // An entry from before a reload: the answers are gone.
        target = 0;
      } else if (target >= resultIndex && !decisionRef.current) {
        // Forward to a result whose answers were changed since: stay.
        target = Math.min(stepRef.current, resultIndex - 1);
      }
      if (target !== entry.gprCheckStep) {
        window.history.replaceState(
          flowEntry(pathRef.current, target, entry.gprCheckDepth),
          ''
        );
      }
      setCurrentStep(target);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [steps.length, resultIndex]);

  // A changed answer outdates the result; the next "Next" decides again.
  useEffect(() => {
    if (stepRef.current < resultIndex) setDecision(null);
  }, [formData, resultIndex]);

  /** Go to `target` by `back` entries of history when there are that many. */
  const rewindTo = useCallback((target: number, back: number) => {
    const entry =
      typeof window === 'undefined'
        ? null
        : readFlowEntry(window.history.state, pathRef.current);
    const n = back < 0 && entry ? entry.gprCheckDepth : back;
    if (entry && n > 0 && entry.gprCheckDepth >= n) {
      pendingPop.current = target;
      window.history.go(-n);
      return;
    }
    setCurrentStep(target);
  }, []);

  const goToPreviousStep = useCallback(() => {
    if (step === 'result') {
      rewindTo(countryBlock(answers) || isCalc ? 0 : resultFrom, 1);
      return;
    }
    if (currentStep > 0) rewindTo(currentStep - 1, 1);
  }, [step, answers, isCalc, currentStep, resultFrom, rewindTo]);

  const goToAccount = useCallback(() => {
    setCurrentStep(steps.indexOf('account'));
  }, [steps]);

  const editAnswers = useCallback(() => {
    setDecision(null);
    // Back to the flow's first entry: Back from there leaves the page.
    rewindTo(0, -1);
  }, [rewindTo]);

  const resetForm = useCallback(() => {
    setFormData(initialFormData);
    setCurrentStep(0);
    setDecision(null);
    setAttestedStamp(false);
    setShowEmailModal(false);
    setShowEmailSentModal(false);
    setSubmittedEmail('');
  }, [setAttestedStamp]);

  /** The answer set stored with a lead / sign-up (brief § 6). */
  const record = useCallback(() => {
    const d = decision;
    const a = answers;
    return {
      ruleSet: RULE_SET_ID,
      result: d ? d.result : null,
      blockReason: d ? d.blockReason : null,
      answers: {
        citizenship: a.citizenship,
        secondCitizenship: a.secondCitizenship || null,
        residence: a.residence,
        lastContributionMonth: a.lastContribution
          ? toMonthString(a.lastContribution)
          : null,
        localPension: a.localPension || null,
        localPensionEndMonth: a.localPensionEnd
          ? toMonthString(a.localPensionEnd)
          : null,
        effectiveLastMonth:
          d && d.effectiveLast ? toMonthString(d.effectiveLast) : null,
        germanMonths: a.germanMonths || null,
      },
      // Calculator mode adds the estimate inputs and result (brief § 6).
      estimate:
        isEstimateMode && estimate && estimateFields.first
          ? {
              mode: 'calc' as const,
              firstMonth: toMonthString(estimateFields.first),
              months: estimate.months,
              span: estimate.span,
              region: formData.region,
              incomeEntered: Number(formData.salary.replace(/,/g, '')),
              incomeCurrency: estimate.dmEntry
                ? ('DM' as const)
                : ('EUR' as const),
              estimateEur:
                d && d.result !== 'NOT_NOW' ? estimate.rounded : null,
            }
          : null,
      fileFrom:
        d && d.fileFrom && d.result !== 'NOT_NOW'
          ? toFirstDayIso(d.fileFrom)
          : null,
      // Stored first touch; this page's own params fill the gaps.
      ...attributionFields({
        ...parseAttributionParams(window.location.search),
        ...(getAttribution() || { capturedAt: '' }),
      } as Attribution),
      submittedAt: new Date().toISOString(),
    };
  }, [decision, answers, isEstimateMode, estimate, estimateFields, formData]);

  const openEmailModal = useCallback(() => setShowEmailModal(true), []);
  const closeEmailModal = useCallback(() => setShowEmailModal(false), []);

  const submitEmail = useCallback(
    async (email: string) => {
      setIsSubmittingEmail(true);
      setEmailError(null);
      try {
        const legacyResult: EligibilityResult = {
          isEligible: !!decision && decision.result !== 'NOT_NOW',
          reasons: decision ? [decision.result] : [],
        };
        const payload: Record<string, unknown> = {
          email,
          callbackUrl: window.location.origin,
          eligibilityCheck: {
            ...record(),
            attestedAt: attestedAt || new Date().toISOString(),
          },
        };
        if (calculatorData && calculatorData.calculationResult) {
          const result = calculatorData.calculationResult;
          payload.gprSessionData = {
            calculatorData: {
              numberOfJobs: calculatorData.numberOfJobs,
              jobs: calculatorData.jobs,
              calculationResult: {
                statePensionRefund: result.statePensionRefund,
                supplementaryRefund: result.supplementaryRefund,
                totalRefund: result.totalRefund,
                totalMonthsContributed: result.totalMonthsContributed,
                details: result.details,
              },
            },
            eligibilityData: {
              citizenship: formData.citizenship || undefined,
              secondCitizenship: answers.secondCitizenship || undefined,
              residence: formData.residence || undefined,
              ruleSet: RULE_SET_ID,
              result: decision ? decision.result : undefined,
              blockReason: decision?.blockReason || undefined,
              eligibilityResult: legacyResult,
            },
          };
        }
        await apiClient.post('/auth/magic-link/request', payload);
        setSubmittedEmail(email);
        setShowEmailModal(false);
        setShowEmailSentModal(true);
      } catch (error: any) {
        setEmailError(magicLinkErrorMessage(error));
      } finally {
        setIsSubmittingEmail(false);
      }
    },
    [calculatorData, formData, answers, decision, record, attestedAt]
  );

  const submitReminder = useCallback(
    async (email: string) => {
      await apiClient.post('/eligibility-leads', {
        kind: 'reminder',
        email,
        reminderOptIn: true,
        ...record(),
      });
    },
    [record]
  );

  const submitReview = useCallback(
    async (input: ReviewInput) => {
      await apiClient.post('/eligibility-leads', {
        kind: 'review',
        email: input.email,
        firstName: input.firstName,
        lastName: input.lastName,
        message: input.message || undefined,
        hp: input.hp || undefined,
        ...record(),
      });
    },
    [record]
  );

  const clearEmailError = useCallback(() => setEmailError(null), []);
  const closeEmailSentModal = useCallback(
    () => setShowEmailSentModal(false),
    []
  );

  const value = useMemo(
    () => ({
      currentStep,
      step,
      formData,
      answers,
      decision,
      flowType,
      estimateFields,
      estimate,
      geoCountry,
      attested,
      setAttested: setAttestedStamp,
      showEmailModal,
      showEmailSentModal,
      submittedEmail,
      isSubmittingEmail,
      emailError,
      updateFormData,
      goToNextStep,
      goToPreviousStep,
      goToAccount,
      editAnswers,
      canProceed,
      resetForm,
      openEmailModal,
      closeEmailModal,
      submitEmail,
      closeEmailSentModal,
      clearEmailError,
      submitReminder,
      submitReview,
    }),
    [
      currentStep,
      step,
      formData,
      answers,
      decision,
      flowType,
      estimateFields,
      estimate,
      geoCountry,
      attested,
      setAttestedStamp,
      showEmailModal,
      showEmailSentModal,
      submittedEmail,
      isSubmittingEmail,
      emailError,
      updateFormData,
      goToNextStep,
      goToPreviousStep,
      goToAccount,
      editAnswers,
      canProceed,
      resetForm,
      openEmailModal,
      closeEmailModal,
      submitEmail,
      closeEmailSentModal,
      clearEmailError,
      submitReminder,
      submitReview,
    ]
  );

  return (
    <EligibilityContext.Provider value={value}>
      {children}
    </EligibilityContext.Provider>
  );
}

export function useEligibilityCheck() {
  const context = useContext(EligibilityContext);
  if (!context) {
    throw new Error(
      'useEligibilityCheck must be used within EligibilityProvider'
    );
  }
  return context;
}
