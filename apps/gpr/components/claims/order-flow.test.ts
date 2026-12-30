/** Order first, then identity (to-do 42) and the manual check (49). */
import { createHash } from 'crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { claimStatusLabel } from '@/lib/claim-status';
import { EMPLOYERS_COPY } from '@/lib/employer-list';
import {
  isNotRecognised,
  manualCheckCopy,
  uploadErrorMessage,
} from '@/lib/upload-check';
import type { Claim } from '@/lib/claims-api';
import { stepsFor, useClaimsStore } from '@/lib/stores/claims-store';
import { claimStepTitle } from './ClaimsFrame';
import {
  employersAnswer,
  employersUpdate,
  identityStepOpen,
  missingBeforeConfirmation,
} from './form-state';
import { identityContactDate, RESULT_COPY } from '@/lib/eligibility-rules';
import {
  changesInput,
  waitingNothing,
  waitingSteps,
} from './identity-window-copy';
import {
  canOrder,
  ORDER_COPY,
  ORDER_TEXT_VERSIONS,
  PENSION_CONSEQUENCES,
  SERVICE_TERMS_TICK,
} from './order-copy';

const done = (steps: string[]) =>
  Object.fromEntries(steps.map((s) => [s, true])) as Claim['completedSteps'];

describe('step order', () => {
  beforeEach(() => useClaimsStore.getState().reset());

  it('has no identity step before the order', () => {
    for (const type of ['own_refund', 'surviving_spouse'] as const) {
      const steps = stepsFor(type, 'order_first');
      expect(steps).not.toContain('identityConfirmationForm');
      expect(steps.slice(-3)).toEqual([
        'signDocuments',
        'reviewInformation',
        'finalConfirmation',
      ]);
    }
    expect(claimStepTitle('finalConfirmation', null, 'order_first')).toBe(
      'Your claim · Step 9 of 9 · Confirm your order'
    );
  });

  it('keeps the old order for claims started before', () => {
    for (const flow of [null, undefined])
      expect(stepsFor('own_refund', flow)).toContain(
        'identityConfirmationForm'
      );
    useClaimsStore
      .getState()
      .initializeFromClaim(
        done(stepsFor('own_refund').slice(0, 7)),
        'own_refund'
      );
    expect(useClaimsStore.getState().currentStep).toBe(
      'identityConfirmationForm'
    );
  });

  it('goes from the signature to the review', () => {
    const store = useClaimsStore.getState();
    store.initializeFromClaim(done([]), 'own_refund', 'order_first');
    store.goToStep('signDocuments');
    store.goToNextStep();
    expect(useClaimsStore.getState().currentStep).toBe('reviewInformation');
  });

  it('does not ask for the certified form before the order', () => {
    const steps = stepsFor('own_refund', 'order_first');
    const claim = {
      claimType: 'own_refund' as const,
      completedSteps: done(steps),
    };
    expect(
      missingBeforeConfirmation({ ...claim, orderFlow: 'order_first' }, [])
    ).toEqual([]);
    expect(missingBeforeConfirmation(claim, [])).toHaveLength(1);
  });
});

describe('the order', () => {
  it('needs the Service Terms; the early start stays optional', () => {
    const ticks = { accuracy: true, authorization: true, terms: false };
    expect(canOrder(ticks, true)).toBe(false);
    expect(canOrder({ ...ticks, terms: true }, true)).toBe(true);
    expect(canOrder(ticks, false)).toBe(true);
    expect(ORDER_COPY.button).toBe(
      'Order refund service with obligation to pay'
    );
  });
});

describe('wording shown with the order', () => {
  // A changed text needs a new version id: change both lines together.
  it('has a version for each text', () => {
    expect(ORDER_TEXT_VERSIONS).toEqual({
      termsTextVersion: '2026-12-30-draft',
      consequencesTextVersion: '2026-12-30-draft',
    });
    const { before, link, after } = SERVICE_TERMS_TICK;
    const hash = (s: string) =>
      createHash('sha256').update(s).digest('hex').slice(0, 12);
    expect([
      hash(before + link + after),
      hash(PENSION_CONSEQUENCES.text),
    ]).toEqual(['524cd32d8de7', 'f6d26b0678d8']);
  });
});

describe('employers in the address step', () => {
  it('never hold up the claim and send only a known list', () => {
    expect(employersUpdate(null)).toEqual({});
    expect(employersUpdate([''])).toEqual({ employerNames: [] });
    expect(employersUpdate([' Muster GmbH ', ''])).toEqual({
      employerNames: ['Muster GmbH'],
    });
    expect(employersAnswer({})).toBeNull();
    expect(employersAnswer({ employerNames: [] })).toBe(
      'Not provided (optional)'
    );
    expect(employersAnswer({ employerNames: ['A GmbH', 'B AG'] })).toBe(
      'A GmbH, B AG'
    );
  });
});

describe('where the employers are asked', () => {
  const read = (path: string) => readFileSync(join(__dirname, path), 'utf8');
  // Step name -> component, as the claim page has it.
  const page = read('../../app/claims/[id]/page.tsx');
  const sourceOf = (step: string) => {
    const component = page.match(new RegExp(`^  ${step}: (\\w+),$`, 'm'))?.[1];
    expect(component, step).toBeTruthy();
    return read(`steps/${component}.tsx`);
  };

  it.each([
    ['own_refund', 'lastAddressInGermany'],
    ['surviving_spouse', 'lateSpouse'],
  ] as const)('%s: once, in %s, and saved there', (type, where) => {
    for (const flow of ['order_first', null]) {
      const asked = stepsFor(type, flow).flatMap((step) =>
        [...sourceOf(step).matchAll(/<EmployersField\b/g)].map(() => step)
      );
      expect(asked).toEqual([where]);
    }
    expect(sourceOf(where)).toContain('...employersUpdate(employers)');
  });

  it('asks a surviving spouse about the late spouse', () => {
    expect(sourceOf('lateSpouse')).toContain('whose="lateSpouse"');
    expect(sourceOf('lastAddressInGermany')).not.toContain('whose=');
    expect(EMPLOYERS_COPY.lateSpouse.label).toContain('late spouse’s');
    expect(EMPLOYERS_COPY.lateSpouse.help).not.toMatch(/\byou worked\b/);
    expect(EMPLOYERS_COPY.own.label).toBe('Employers in Germany');
  });

  it('shows them once on the review of each claim type', () => {
    const review = sourceOf('reviewInformation');
    const section = (title: string) => {
      const from = review.indexOf(`title="${title}"`);
      expect(from).toBeGreaterThan(0);
      return review.slice(from, review.indexOf('</AccordionSection>', from));
    };
    const shown = /employersAnswer\(claim\) !== null/g;
    expect(review.match(shown)).toHaveLength(2);
    expect(section('Your late spouse').match(shown)).toHaveLength(1);
    expect(section('Last Address in Germany').match(shown)).toHaveLength(1);
  });
});

describe('identity step after the order', () => {
  const ordered = {
    orderFlow: 'order_first',
    status: 'submitted' as const,
    completedSteps: done(['finalConfirmation']),
  };
  it('is open until the certified form has arrived', () => {
    expect(identityStepOpen(ordered)).toBe(true);
    expect(claimStatusLabel(ordered)).toBe('Confirm your identity');
    expect(
      identityStepOpen({
        ...ordered,
        completedSteps: done(['identityConfirmationForm']),
      })
    ).toBe(false);
    for (const status of ['draft', 'rejected', 'completed'] as const)
      expect(identityStepOpen({ ...ordered, status })).toBe(false);
    expect(identityStepOpen({ ...ordered, orderFlow: null })).toBe(false);
  });

  it("goes by the server's view when there is one", () => {
    // Staff or a correction request added the form.
    const arrived = { ...ordered, identityStep: false };
    expect(identityStepOpen(arrived)).toBe(false);
    expect(claimStatusLabel(arrived)).not.toBe('Confirm your identity');
    // The step is ticked, but the form was taken off the claim.
    expect(
      identityStepOpen({
        ...ordered,
        completedSteps: done(['identityConfirmationForm']),
        identityStep: true,
      })
    ).toBe(true);
  });
});

describe('an order that waits for its filing date', () => {
  it('shows the dates of the handover', () => {
    expect(
      waitingSteps({
        fileFrom: '2027-04-01',
        contactOn: '2027-02-15',
        waitingEnds: 'March 2027',
        emailed: true,
      }).map((s) => s.title)
    ).toEqual([
      '15 February 2027 — Identity confirmation',
      '1 April 2027 — Earliest filing date',
    ]);
    expect(
      identityContactDate({ year: 2027, month: 4 }, new Date('2026-12-31'))
    ).toBe('15 February 2027');
    expect(
      identityContactDate({ year: 2027, month: 4 }, new Date('2027-02-16'))
    ).toBeNull();
  });

  it('promises an e-mail only when one is sent', () => {
    const screen = (emailed: boolean) => {
      const w = {
        fileFrom: '2027-04-01',
        contactOn: '2027-02-15',
        waitingEnds: 'March 2027',
        emailed,
      };
      return [...waitingSteps(w).map((s) => s.text), waitingNothing(w)].join(
        ' '
      );
    };
    expect(screen(true)).toContain("We'll email you");
    expect(screen(false)).not.toMatch(/e-?mail|contact you/i);
    expect(screen(false)).toContain(
      'Please come back to your account from 15 February 2027.'
    );
    const outro = RESULT_COPY.proceedFromDate.outro('15 February 2027');
    expect(outro).not.toMatch(/contact you/);
  });

  it('is not asked for the certificate, and says that it waits', () => {
    const waiting = {
      orderFlow: 'order_first',
      status: 'submitted' as const,
      completedSteps: done(['finalConfirmation']),
      identityStep: false,
      identityPhase: 'waiting' as const,
    };
    expect(identityStepOpen(waiting)).toBe(false);
    expect(claimStatusLabel(waiting)).toBe('Waiting for eligibility');
    const asked = {
      ...waiting,
      identityStep: true,
      identityPhase: 'questions' as const,
    };
    expect(claimStatusLabel(asked)).toBe('Confirm your identity');
  });

  it('needs all three answers; the note only goes with a change', () => {
    expect(changesInput({ residence: false, work: false }, '')).toBeNull();
    const no = { residence: false, citizenship: false, work: false };
    expect(changesInput(no, 'typed, then switched to No')).toEqual({
      ...no,
      note: '',
    });
    expect(changesInput({ ...no, work: true }, ' Austria ')).toEqual({
      ...no,
      work: true,
      note: 'Austria',
    });
  });
});

describe('an upload the check did not recognise', () => {
  const refused = {
    response: { data: { error: 'Not a passport', code: 'not_recognised' } },
  };
  it('offers the manual check; a failed transfer is a retry', () => {
    expect(isNotRecognised(refused)).toBe(true);
    expect(isNotRecognised(new Error('Network Error'))).toBe(false);
    expect(
      isNotRecognised({ response: { data: { error: 'Too large' } } })
    ).toBe(false);
    expect(uploadErrorMessage(new Error('Network Error'))).toBe(
      'The upload did not go through. Please try again.'
    );
    expect(uploadErrorMessage(refused)).toBe('Not a passport');
    expect(manualCheckCopy('your passport').title).toBe(
      "We couldn't verify your passport automatically"
    );
  });
});
