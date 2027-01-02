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
import { friendCodeField } from '@/lib/friend-referral';
import {
  GPRFormData,
  JobData,
  MONTHS as CALC_MONTHS,
} from '@/hooks/useGPRCalculator';
import {
  attributionPayload,
  captureAttribution,
  getAttribution,
  parseAttributionParams,
  type Attribution,
} from '@/lib/attribution';
import {
  checkAnswers,
  estimateFieldsOf,
  toYearMonth,
  withAnswers,
} from '@/lib/check-answers';
import {
  confirmedMonths,
  openingStep,
  parseCheckPrefill,
  secondFromLink,
  withoutAnswers,
  type CheckPrefill,
} from '@/lib/check-prefill';
import {
  loadServiceExclusions,
  recordServiceExclusion,
  useServiceExclusions,
} from '@/lib/service-exclusions';
import {
  FIRST_TABLE_YEAR,
  calculatorDecision,
  estimateRefund,
  type Estimate,
  type Region,
} from '@/lib/refund-estimate';
import {
  RULE_SET_ID,
  countryBlock,
  currentMonth,
  decide,
  isComplete,
  monthIndex,
  toFirstDayIso,
  toMonthString,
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
  /** Empty only after a link that leaves it out: then it is asked. */
  region: Region | '';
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

/** Exported for the tests, which render a step with a given state. */
export const EligibilityContext = createContext<EligibilityContextType | null>(
  null
);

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
  const currentYear = currentMonth().year;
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

/** A month after the current one cannot be a past contribution month. */
export function isFutureMonth(ym: YearMonth | null, now = new Date()) {
  return !!ym && monthIndex(ym) > monthIndex(currentMonth(now));
}

/** Years for the First-month select: the rate table starts in 1975. */
export function getFirstMonthYears(): string[] {
  return getYears().filter((y) => Number(y) >= FIRST_TABLE_YEAR);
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

function attributionFields(a: Attribution | null, search = '') {
  const { capturedAt: _capturedAt, ...fields } = attributionPayload(
    a,
    parseAttributionParams(search)
  );
  return fields;
}

/**
 * Browser-history entry of one flow step (user-flow checklist 7.2): every
 * step is its own entry, so the browser's Back and Forward move through
 * the steps instead of leaving the page. `depth` counts the flow entries
 * below this one; the page's own entry is depth 0. `path` keeps a pop on
 * another page's entry from moving this flow. `shortcuts` counts the entries
 * that same-page links (`#…`) put on top of this step: the on-page Back
 * passes over them.
 */
interface FlowEntry {
  gprCheckStep: number;
  gprCheckDepth: number;
  gprCheckPath: string;
  gprCheckShortcuts: number;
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
  depth: number,
  shortcuts = 0
): Record<string, unknown> & FlowEntry {
  const current = window.history.state;
  return {
    ...(current && typeof current === 'object' ? current : {}),
    gprCheckStep: step,
    gprCheckDepth: depth,
    gprCheckPath: path,
    gprCheckShortcuts: shortcuts,
  };
}

/** This page's address without the answers a link brought. */
function cleanAddress(): string {
  const { pathname, search, hash } = window.location;
  return pathname + withoutAnswers(search) + hash;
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
    gprCheckShortcuts:
      typeof s.gprCheckShortcuts === 'number' ? s.gprCheckShortcuts : 0,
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

  const updateFormData = useCallback(
    (data: Partial<EligibilityFormData>) => {
      setFormData((prev) => withAnswers(prev, data));
      // A changed answer outdates the result; the next "Next" decides again.
      if (stepRef.current < resultIndex) setDecision(null);
    },
    [resultIndex]
  );

  const setAttestedStamp = useCallback((v: boolean) => {
    setAttested(v);
    setAttestedAt(v ? new Date().toISOString() : null);
  }, []);

  // The link's answers, and whether the opening screen can be chosen (below).
  const [link, setLink] = useState<CheckPrefill | null>(null);
  const [linkReady, setLinkReady] = useState(false);

  // Prefill from the link: the marketing hero card and partner widgets
  // (lib/check-prefill.ts). The answers are filled in; the visitor confirms
  // them by pressing Next, and only that decides.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    // First-touch attribution for visitors who land on the funnel directly.
    captureAttribution();
    const prefill = parseCheckPrefill(window.location.search);
    if (!Object.keys(prefill).length) return;
    // The second citizenship waits for the screen that shows it.
    setFormData((prev) => ({
      ...prev,
      ...prefill,
      secondCitizenship: '',
      showSecondCitizenship: false,
    }));
    if (!prefill.citizenship || !prefill.residence || isCalc) return;
    setLink(prefill);
    // The configured service exclusions decide too: wait for them (the
    // defaults apply if they cannot be loaded).
    void loadServiceExclusions().then(() => setLinkReady(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-render once the configured exclusion list is in.
  useServiceExclusions();

  // Count every check that ends on a service exclusion (anonymous). Not in
  // the calculator: its page says that the inputs are not sent to us before
  // a request is submitted.
  useEffect(() => {
    if (isEstimateMode) return;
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

  const answers: EligibilityAnswers = useMemo(
    () =>
      checkAnswers(
        formData,
        lastYm,
        isCalc
          ? { months: calc.months, always: true }
          : isEstimateMode
            ? { months: estimateFields.months }
            : null
      ),
    [formData, isCalc, isEstimateMode, calc, lastYm, estimateFields]
  );

  // Open a link with both countries. The visitor could use the screen while
  // it loaded, so the answers as they are now count, not those in the link.
  useEffect(() => {
    if (!link || !linkReady || currentStep !== 0) return;
    const opening = openingStep(link, answers);
    if (opening === 'result') {
      setDecision(decide(answers));
      setResultFrom(0);
    }
    setCurrentStep(steps.indexOf(opening));
    // Once, when the link is ready.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link, linkReady]);

  // Nothing the visitor cannot see may decide: the link's second citizenship
  // joins the answers on the work screen, the first time it opens.
  const secondShown = useRef(false);
  useEffect(() => {
    if (!link || step !== 'work' || secondShown.current) return;
    secondShown.current = true;
    setFormData((prev) => ({ ...prev, ...secondFromLink(link, prev) }));
  }, [link, step]);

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
    if (!first || !last || months === null || !formData.region) return null;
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
      setDecision(calculatorDecision(decide(answers), estimate));
      setResultFrom(steps.indexOf('estimate'));
      setCurrentStep(resultIndex);
      return;
    }
    setCurrentStep((prev) => Math.min(prev + 1, steps.length - 1));
  }, [
    canProceed,
    step,
    answers,
    estimate,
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
  // The flow's entry the browser was last on, and the fragment it had.
  const lastRef = useRef<{ entry: FlowEntry; hash: string } | null>(null);

  /** Write the current entry of the history. */
  const stampEntry = useCallback(
    (
      how: 'pushState' | 'replaceState',
      step: number,
      depth: number,
      shortcuts = 0,
      address?: string
    ) => {
      const state = flowEntry(pathRef.current, step, depth, shortcuts);
      window.history[how](state, '', address);
      lastRef.current = { entry: state, hash: window.location.hash };
    },
    []
  );

  /**
   * The flow's state of the current entry. A same-page link (`#…`) makes an
   * entry without it, on which Back would do nothing: it gets the step the
   * visitor was on. A link to the fragment already in the address replaces
   * the entry instead of adding one.
   */
  const ownEntry = useCallback((): FlowEntry | null => {
    const entry = readFlowEntry(window.history.state, pathRef.current);
    const last = lastRef.current;
    if (entry || !last || window.location.pathname !== pathRef.current) {
      return entry;
    }
    const added = window.location.hash === last.hash ? 0 : 1;
    stampEntry(
      'replaceState',
      last.entry.gprCheckStep,
      last.entry.gprCheckDepth + added,
      last.entry.gprCheckShortcuts + added
    );
    return lastRef.current!.entry;
  }, [stampEntry]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!historyReady.current) {
      // The page's own entry; entries left from before a reload are
      // overwritten as the visitor moves on. The link was read above, so its
      // answers leave the address here.
      historyReady.current = true;
      pathRef.current = window.location.pathname;
      stampEntry('replaceState', currentStep, 0, 0, cleanAddress());
      return;
    }
    if (pendingPop.current !== null) return;
    const entry = ownEntry();
    if (entry && entry.gprCheckStep === currentStep) return;
    stampEntry(
      'pushState',
      currentStep,
      entry ? entry.gprCheckDepth + 1 : 0,
      0,
      cleanAddress()
    );
  }, [currentStep, ownEntry, stampEntry]);

  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const pending = pendingPop.current;
      pendingPop.current = null;
      const entry = readFlowEntry(e.state, pathRef.current);
      if (!entry) {
        // A same-page link was clicked: the step stays.
        ownEntry();
        return;
      }
      lastRef.current = { entry, hash: window.location.hash };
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
        stampEntry(
          'replaceState',
          target,
          entry.gprCheckDepth,
          entry.gprCheckShortcuts
        );
      }
      setCurrentStep(target);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [steps.length, resultIndex, ownEntry, stampEntry]);

  /** Go to `target`, `back` steps of history away, when it has that many. */
  const rewindTo = useCallback(
    (target: number, back: number) => {
      const entry = typeof window === 'undefined' ? null : ownEntry();
      const n = entry
        ? back < 0
          ? entry.gprCheckDepth
          : back + entry.gprCheckShortcuts
        : back;
      if (entry && n > 0 && entry.gprCheckDepth >= n) {
        pendingPop.current = target;
        window.history.go(-n);
        return;
      }
      setCurrentStep(target);
    },
    [ownEntry]
  );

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
    // Exact months from a partner widget; the calculator has its own.
    const linkMonths = isEstimateMode
      ? null
      : confirmedMonths(formData, a.germanMonths);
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
        ...(linkMonths ? { contributionMonths: linkMonths } : {}),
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
      // Stored first touch and every arrival since (lib/attribution.ts);
      // this page's own params fill the gaps at the top.
      ...attributionFields(getAttribution(), window.location.search),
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
          ...friendCodeField(),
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
        ...friendCodeField(),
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
        ...friendCodeField(),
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
