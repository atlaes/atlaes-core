/**
 * Calculator handover, 30 Dec 2026: "Acceptance tests before launch" and
 * the three faults of "What to fix first". Each case walks through the
 * calculator as a visitor does and reads the result card. Synthetic inputs.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hits = vi.hoisted(() => vi.fn());
vi.mock('@/lib/service-exclusions', () => ({
  loadServiceExclusions: () => ({ then: (done: () => void) => done() }),
  recordServiceExclusion: hits,
  useServiceExclusions: () => true,
}));

import {
  EligibilityContext,
  EligibilityProvider,
  useEligibilityCheck,
  type EligibilityFlowType,
} from '@/hooks/useEligibilityCheck';
import EstimateStep from '@/components/eligibility/steps/EstimateStep';
import ResultStep from '@/components/eligibility/steps/ResultStep';

/** The provider renders no elements here, so React needs only these. */
function fakePage() {
  const events = { addEventListener() {}, removeEventListener() {} };
  const document = { ...events, nodeType: 9, cookie: '', referrer: '' };
  const entries: unknown[] = [null];
  let onPop = (_: { state: unknown }) => {};
  const history = {
    get state() {
      return entries[entries.length - 1];
    },
    replaceState(s: unknown) {
      entries[entries.length - 1] = s;
    },
    pushState(s: unknown) {
      entries.push(s);
    },
    go(n: number) {
      entries.splice(n);
      onPop({ state: history.state });
    },
  };
  vi.stubGlobal('document', document);
  vi.stubGlobal('window', {
    ...events,
    addEventListener(type: string, f: typeof onPop) {
      if (type === 'popstate') onPop = f;
    },
    document,
    history,
    location: {
      search: '',
      hash: '',
      pathname: '/refund-calculator',
      hostname: 'gpr.test',
      host: 'gpr.test',
      origin: 'https://gpr.test',
    },
    HTMLIFrameElement: class {},
  });
  return { ...events, nodeType: 1, tagName: 'DIV', ownerDocument: document };
}

let root: Root | null = null;
let check: ReturnType<typeof useEligibilityCheck>;
function Probe() {
  check = useEligibilityCheck();
  return null;
}
function open(flowType: EligibilityFlowType = 'calc') {
  const container = fakePage() as unknown as HTMLElement;
  act(() => {
    root = createRoot(container);
    root.render(
      React.createElement(EligibilityProvider, {
        flowType,
        children: React.createElement(Probe),
      })
    );
  });
}

const set = (data: Parameters<typeof check.updateFormData>[0]) =>
  act(() => check.updateFormData(data));
const next = () => act(() => check.goToNextStep());
/** What the visitor sees: the step's HTML, tags included. */
const html = (step: () => React.ReactNode) =>
  renderToStaticMarkup(
    React.createElement(
      EligibilityContext.Provider,
      { value: check },
      React.createElement(step)
    )
  );
const card = () => html(ResultStep);

type Month = [year: number, month: number];
interface Case {
  first: Month;
  last: Month;
  salary: string;
  region?: 'west' | 'east';
  months?: string;
}
const dates = ({ first, last }: Pick<Case, 'first' | 'last'>) => ({
  firstContributionMonth: String(first[1]),
  firstContributionYear: String(first[0]),
  lastContributionMonth: String(last[1]),
  lastContributionYear: String(last[0]),
});

/** An Indian citizen in India without other insurance, up to the result. */
function calculate(c: Case) {
  open();
  set({ citizenship: 'IN', residence: 'IN' });
  next();
  const { firstContributionMonth, firstContributionYear, ...last } = dates(c);
  set({ ...last, localPension: 'no' });
  next();
  expect(check.step).toBe('estimate');
  set({ firstContributionMonth, firstContributionYear });
  if (c.months) set({ contributionMonths: c.months, monthsEdited: true });
  set({ region: c.region ?? 'west', salary: c.salary });
  expect(check.canProceed()).toBe(true);
  next();
  expect(check.step).toBe('result');
}

const today = (iso: string) => vi.setSystemTime(new Date(iso));
const CLAIM = ['Proceed to your refund claim', 'Create my account'];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  today('2026-12-30T12:00:00+01:00');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  hits.mockClear();
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('amounts', () => {
  it.each<[string, Case, string]>([
    [
      'West, 2022–2023, €4,000',
      { first: [2022, 1], last: [2023, 12], salary: '4000' },
      '€8,928',
    ],
    [
      'the same dates with 18 months',
      { first: [2022, 1], last: [2023, 12], salary: '4000', months: '18' },
      '€6,696',
    ],
    [
      'West, 2023–2024, €8,000',
      { first: [2023, 1], last: [2024, 12], salary: '8000' },
      '€16,573',
    ],
    [
      'West, 1999, DM 2,000',
      { first: [1999, 1], last: [1999, 12], salary: '2000' },
      '€1,209',
    ],
    [
      'West, 2001–2002, €2,000',
      { first: [2001, 1], last: [2002, 12], salary: '2000' },
      '€4,584',
    ],
    [
      'East, July–December 1990, DM 2,000',
      {
        first: [1990, 7],
        last: [1990, 12],
        salary: '2000',
        region: 'east',
      },
      '€574',
    ],
    [
      'East, all of 1990, DM 2,000',
      {
        first: [1990, 1],
        last: [1990, 12],
        salary: '2000',
        region: 'east',
      },
      '€574',
    ],
  ])('%s', (_, c, amount) => {
    calculate(c);
    expect(card()).toContain(`<p class="elig-estimate-figure">${amount}</p>`);
  });

  it('the unrounded 2023–2024 total is €16,572.60', () => {
    calculate({ first: [2023, 1], last: [2024, 12], salary: '8000' });
    expect(check.estimate?.total).toBeCloseTo(16572.6, 2);
  });

  it('East, all of 1990: says that six months are left out', () => {
    calculate({
      first: [1990, 1],
      last: [1990, 12],
      salary: '2000',
      region: 'east',
    });
    expect(check.estimate).toMatchObject({ skippedEast: 6 });
    expect(card()).toMatch(/\b6\b[^<]*June 1990|June 1990[^<]*\b6\b/);
  });

  it('a new region or month count gives a new amount', () => {
    calculate({ first: [2023, 1], last: [2023, 12], salary: '8000' });
    const west = check.estimate?.total;
    set({ region: 'east' });
    const east = check.estimate?.total;
    expect(east).toBeLessThan(west!);
    set({ contributionMonths: '6', monthsEdited: true });
    expect(check.estimate?.total).toBeCloseTo(east! / 2, 2);
  });
});

describe('a lowered month count belongs to its dates', () => {
  it('new dates give the count of the new period again', () => {
    calculate({
      first: [2022, 1],
      last: [2023, 12],
      salary: '4000',
      months: '18',
    });
    expect(check.estimate?.total).toBeCloseTo(6696, 2);
    // Another period of the same length: the 18 were not said about it.
    set(dates({ first: [2023, 1], last: [2024, 12] }));
    expect(check.formData.monthsEdited).toBe(false);
    expect(check.formData.contributionMonths).toBe('');
    set({ salary: '8000' });
    expect(Math.round(check.estimate!.total)).toBe(16573);
  });

  it('the same dates again, a new region or salary keep it', () => {
    calculate({
      first: [2022, 1],
      last: [2023, 12],
      salary: '4000',
      months: '18',
    });
    set(dates({ first: [2022, 1], last: [2023, 12] }));
    set({ region: 'east', salary: '3000' });
    expect(check.formData).toMatchObject({
      contributionMonths: '18',
      monthsEdited: true,
    });
  });

  it('a count typed together with new dates is kept', () => {
    calculate({
      first: [2022, 1],
      last: [2023, 12],
      salary: '4000',
      months: '18',
    });
    set({
      ...dates({ first: [2023, 1], last: [2024, 12] }),
      contributionMonths: '20',
      monthsEdited: true,
    });
    expect(check.formData).toMatchObject({
      contributionMonths: '20',
      monthsEdited: true,
    });
  });
});

describe('fault 1: every month is in East Germany up to June 1990', () => {
  const east = { region: 'east' as const, salary: '2000' };

  it('January–June 1990: explanation, review and edit, nothing else', () => {
    calculate({ first: [1990, 1], last: [1990, 6], ...east });
    const shown = card();
    expect(shown).toContain('No refundable months in this period');
    expect(shown).toContain(
      'German pension contributions for work in East Germany up to and including June 1990 can’t be refunded. All the months you entered fall within that period. If you also worked in Germany after June 1990, add those months and calculate again.'
    );
    expect(
      [...shown.matchAll(/<button[^>]*>([^<]*)</g)].map((m) => m[1])
    ).toEqual(['Ask us to review your case for free', 'Change my answers']);
    expect(shown).not.toContain('€');
    for (const claim of CLAIM) expect(shown).not.toContain(claim);
  });

  it('is not used when some months count, in the West or for 60 months', () => {
    for (const c of [
      { first: [1990, 1], last: [1990, 7], ...east },
      { first: [1990, 1], last: [1990, 6], salary: '2000' },
      { first: [2019, 1], last: [2023, 12], salary: '4000' },
    ] as Case[]) {
      calculate(c);
      expect(card()).not.toContain('No refundable months');
      act(() => root?.unmount());
    }
  });
});

describe('fault 2: the salary belongs to one currency', () => {
  const in1999 = dates({ first: [1999, 1], last: [1999, 12] });
  const in2023 = dates({ first: [2023, 1], last: [2024, 12] });
  const label = () =>
    html(EstimateStep).match(/Average gross monthly salary \((DM|€)\)/)?.[1];

  it('€ → DM → €: empty each time, no result before a new salary', () => {
    calculate({ first: [2023, 1], last: [2024, 12], salary: '8000' });
    act(() => check.goToPreviousStep());
    expect(check.step).toBe('estimate');
    for (const [period, currency] of [
      [in1999, 'DM'],
      [in2023, '€'],
    ] as const) {
      set(period);
      expect(label()).toBe(currency);
      expect(check.formData.salary).toBe('');
      expect(check.estimate).toBeNull();
      expect(check.decision).toBeNull();
      expect(check.canProceed()).toBe(false);
      next();
      expect(check.step).toBe('estimate');
      set({ salary: '2000' });
      expect(check.canProceed()).toBe(true);
    }
  });

  it('also while the new range is invalid for a moment', () => {
    calculate({ first: [2023, 1], last: [2024, 12], salary: '8000' });
    act(() => check.goToPreviousStep());
    set({ lastContributionYear: '1999' });
    expect(check.canProceed()).toBe(false);
    expect(check.formData.salary).toBe('');
  });

  it('a date change within one currency keeps it', () => {
    calculate({ first: [2023, 1], last: [2024, 12], salary: '8000' });
    set({ firstContributionYear: '2022' });
    expect(check.formData.salary).toBe('8000');
  });

  it('a period across January 2002 asks for euros and explains DM pay', () => {
    const hint =
      'Convert any pay you received in Deutsche Mark to euros before working out your average. Divide the DM amount by 1.95583.';
    calculate({ first: [2001, 1], last: [2002, 12], salary: '2000' });
    expect(label()).toBe('€');
    expect(html(EstimateStep)).toContain(hint);
    set({ firstContributionYear: '2002' });
    expect(html(EstimateStep)).not.toContain(hint);
  });
});

describe('fault 3: the earliest filing date', () => {
  const until = (last: Month): Case => ({
    first: [2023, 1],
    last,
    salary: '4000',
  });

  it('December 2024: the full date, both actions, no two-month promise', () => {
    calculate(until([2024, 12]));
    const shown = card();
    expect(shown).toContain(
      'You can start now and apply from 1 January 2027</h2>'
    );
    expect(shown).toContain(
      'Based on your answers, your earliest filing date is <strong>1 January 2027</strong>, assuming no later compulsory insurance restarted the waiting period. You can create your account now so we can prepare your application. We’ll confirm that nothing has changed before submitting it. You can also ask us to remind you closer to the date.'
    );
    expect(shown).toContain('Create my account now');
    expect(shown).toContain('Remind me, no account yet');
    expect(shown).not.toMatch(/two months before/i);
  });

  it.each<[Month, string | null]>([
    [[2024, 11], null],
    [[2024, 12], '1 January 2027'],
    [[2025, 1], '1 February 2027'],
  ])('last month %s on 30 December 2026', (last, from) => {
    calculate(until(last));
    if (from) expect(card()).toContain(`apply from ${from}`);
    else expect(check.decision?.result).toBe('PROCEED');
  });

  it('follows the calendar in Berlin, not the clock of the visitor', () => {
    today('2026-12-31T22:59:00Z'); // 23:59 in Berlin
    calculate(until([2024, 12]));
    expect(check.decision?.result).toBe('PROCEED_FROM_DATE');
    act(() => root?.unmount());
    today('2026-12-31T23:00:00Z'); // midnight in Berlin
    calculate(until([2024, 12]));
    expect(check.decision?.result).toBe('PROCEED');
  });
});

describe('the 60-month rule for an Indian citizen', () => {
  const period: Case = { first: [2019, 1], last: [2023, 12], salary: '4000' };

  it('60 months: review, no standard claim', () => {
    calculate(period);
    expect(check.decision).toMatchObject({
      result: 'NOT_NOW',
      blockReason: 'sixty-months',
    });
    for (const claim of CLAIM) expect(card()).not.toContain(claim);
  });

  it('59 months: passes', () => {
    calculate({ ...period, months: '59' });
    expect(check.decision?.result).toBe('PROCEED');
  });
});

it('sends nothing about a country we do not serve from the calculator', () => {
  open();
  set({ citizenship: 'MA', residence: 'MA' });
  next();
  next();
  expect(hits).not.toHaveBeenCalled();
});

it('the actions are marked for the lead source', () => {
  calculate({ first: [2022, 1], last: [2023, 12], salary: '4000' });
  expect(card()).toContain('data-claim-start="calculator"');
});
