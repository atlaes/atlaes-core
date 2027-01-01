'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { apiErrorMessage } from '@/lib/account-api';
import type { PayoutState } from '@/lib/payout-api';
import { CaseChoice } from './CaseChoice';
import { CASES_COPY } from './copy';
import { OtherPayoutNotice } from './OtherPayoutNotice';
import type { PayoutView } from './usePayout';

const HELP_HREF = '/contact-us';

/** Progress of the whole journey (spec v1.5 §B). */
export const JOURNEY_STEPS = [
  'Decision',
  'Your refund',
  'Payout method',
  'Review & sign',
] as const;
export type JourneyStep = 1 | 2 | 3 | 4;

/**
 * Task chrome for the payout screens (Figma B 08–13): 72px top bar with
 * the wordmark, the task title in the centre, Help / Save & exit on the
 * right; body column 640 with the progress of the journey (4 steps).
 */
export function PayoutFrame({
  title,
  step,
  children,
}: {
  title: string;
  /** Omitted outside the journey (no payout follows, after signing). */
  step?: JourneyStep;
  children: ReactNode;
}) {
  return (
    <div className="pay">
      <header className="pay-topbar">
        <Link href="/account" className="pay-logo">
          <span>Germany ››</span>
          <span>Pension Refund</span>
        </Link>
        <p className="pay-topbar-title">{title}</p>
        <nav className="pay-topbar-right" aria-label="Task">
          <Link href={HELP_HREF} className="pay-help">
            Help
          </Link>
          <Link href="/account" className="pay-exit">
            Save &amp; exit
          </Link>
        </nav>
      </header>
      <div className="pay-body">
        {step ? (
          <ol className="pay-progress" aria-label="Progress">
            {JOURNEY_STEPS.map((label, i) => (
              <li
                key={label}
                data-on={i < step ? 'true' : 'false'}
                aria-current={i + 1 === step ? 'step' : undefined}
              >
                {label}
              </li>
            ))}
          </ol>
        ) : null}
        <div className="pay-col">
          <OtherPayoutNotice />
          {children}
        </div>
      </div>
    </div>
  );
}

export function releaseTitle(step: JourneyStep, additional = false): string {
  return `Release your ${additional ? 'additional ' : ''}refund · Step ${step} of 4 · ${JOURNEY_STEPS[step - 1]}`;
}

export const REVIEW_TITLE = 'Review your refund decision';

/** Step 1 of the journey, or a task of its own when no payout follows. */
export function reviewChrome(data: PayoutState): {
  title: string;
  step?: JourneyStep;
} {
  return data.release
    ? { title: releaseTitle(1, data.release.additional), step: 1 }
    : { title: REVIEW_TITLE };
}

export function Question({ title, lead }: { title: string; lead?: ReactNode }) {
  return (
    <div className="pay-question">
      <h1 className="pay-h1">{title}</h1>
      {lead ? <p className="pay-lead">{lead}</p> : null}
    </div>
  );
}

export function Footer({
  backHref,
  onBack,
  cta,
  onCta,
  disabled,
  type = 'button',
}: {
  backHref?: string;
  onBack?: () => void;
  cta: string;
  onCta?: () => void;
  disabled?: boolean;
  type?: 'button' | 'submit';
}) {
  return (
    <div className="pay-footer">
      {backHref ? (
        <Link href={backHref} className="pay-back">
          ← Back
        </Link>
      ) : onBack ? (
        <button type="button" onClick={onBack} className="pay-back">
          ← Back
        </button>
      ) : (
        <span />
      )}
      <button
        type={type}
        className="pay-cta"
        onClick={onCta}
        disabled={disabled}
      >
        <span>{cta}</span>
        <span aria-hidden="true">→</span>
      </button>
    </div>
  );
}

/** Loading / no case / error states inside the task chrome. */
export function PayoutStateView({
  view,
  title,
}: {
  view: Exclude<PayoutView, { state: 'ready' }>;
  title: string;
}) {
  return (
    <PayoutFrame title={title}>
      {view.state === 'loading' ? (
        <div className="acc-loading" role="status">
          <Loader2 className="acc-spin" aria-hidden />
          <span>Loading…</span>
        </div>
      ) : view.state === 'empty' ? (
        <NothingOpen />
      ) : view.state === 'choose' ? (
        <>
          <Question title={CASES_COPY.title} lead={CASES_COPY.lead} />
          <CaseChoice cases={view.cases} />
        </>
      ) : (
        <>
          <Question title="We could not load this task" />
          <p className="pay-error" role="alert">
            {apiErrorMessage(view.error, 'Something went wrong on our side.')}
          </p>
          <Footer backHref="/account" cta="Try again" onCta={view.retry} />
        </>
      )}
    </PayoutFrame>
  );
}

export function NothingOpen() {
  return (
    <>
      <Question
        title="Nothing to do here right now"
        lead="Your account overview shows anything that still needs your attention."
      />
      <div className="pay-footer">
        <span />
        <Link href="/account" className="pay-cta">
          <span>Back to your account</span>
          <span aria-hidden="true">→</span>
        </Link>
      </div>
    </>
  );
}
