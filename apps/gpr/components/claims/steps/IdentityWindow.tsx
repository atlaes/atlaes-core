'use client';

import { useState } from 'react';
import Link from 'next/link';
import type { Claim } from '@/lib/claims-api';
import { apiErrorMessage } from '@/lib/api';
import { useIdentityAnswersMutation } from '@/lib/queries/claims-queries';
import { formatLongDate } from '@/components/account/format';
import ErrorNotice from '../ErrorNotice';
import {
  changesInput,
  QUESTIONS_COPY,
  REVIEW_COPY,
  WAITING_COPY,
  waitingNothing,
  waitingSteps,
  type ChangeAnswers,
} from '../identity-window-copy';

/**
 * An ordered claim whose certificate has to wait: the waiting screen up to
 * the 45th day before the filing date, then "Has anything changed?", and the
 * note while we check a change. The server refuses the certificate meanwhile.
 */
export default function IdentityWindow({ claim }: { claim: Claim }) {
  if (claim.identityPhase === 'questions')
    return <Questions claimId={claim.id} />;
  if (claim.identityPhase === 'waiting' && claim.identityWaiting) {
    const w = claim.identityWaiting;
    return (
      <Screen title={WAITING_COPY.title} lead={WAITING_COPY.thanks}>
        <h2 className="claims-section-title">
          {WAITING_COPY.fileFrom(formatLongDate(w.fileFrom))}
        </h2>
        <p>{WAITING_COPY.waitingEnds(w.waitingEnds)}</p>
        <h3 className="claims-section-title">{WAITING_COPY.nextHeading}</h3>
        {waitingSteps(w).map((step) => (
          <div key={step.title} className="claims-identity-date">
            <p className="claims-info-box-title">{step.title}</p>
            <p>{step.text}</p>
          </div>
        ))}
        <p>{waitingNothing(w)}</p>
        <AccountLink />
      </Screen>
    );
  }
  return (
    <Screen title={REVIEW_COPY.title} lead={REVIEW_COPY.body}>
      <AccountLink />
    </Screen>
  );
}

function Screen({
  title,
  lead,
  children,
}: {
  title: string;
  lead: string;
  children: React.ReactNode;
}) {
  return (
    <div className="claims-step-container">
      <div className="claims-step-header">
        <h1 className="claims-step-title">{title}</h1>
        <p className="claims-step-description">{lead}</p>
      </div>
      <div className="claims-step-content claims-identity-window">
        {children}
      </div>
    </div>
  );
}

const AccountLink = () => (
  <div>
    <Link href="/account" className="claims-btn claims-btn-primary">
      {WAITING_COPY.button}
    </Link>
  </div>
);

function Questions({ claimId }: { claimId: string }) {
  const [answers, setAnswers] = useState<ChangeAnswers>({});
  const [note, setNote] = useState('');
  const save = useIdentityAnswersMutation(claimId);
  const input = changesInput(answers, note);
  const changed = Object.values(answers).some(Boolean);
  return (
    <Screen title={QUESTIONS_COPY.title} lead={QUESTIONS_COPY.lead}>
      {QUESTIONS_COPY.questions.map(([key, text]) => (
        <fieldset key={key} className="claims-form-group">
          <legend className="claims-form-label">{text}</legend>
          <div className="claims-yes-no">
            {([true, false] as const).map((value) => (
              <label key={String(value)}>
                <input
                  type="radio"
                  name={key}
                  checked={answers[key] === value}
                  onChange={() => setAnswers((a) => ({ ...a, [key]: value }))}
                />
                {value ? QUESTIONS_COPY.yes : QUESTIONS_COPY.no}
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      {changed && (
        <div className="claims-form-group">
          <label className="claims-form-label" htmlFor="identity-note">
            {QUESTIONS_COPY.note}
          </label>
          <textarea
            id="identity-note"
            className="claims-input"
            rows={3}
            maxLength={2000}
            aria-describedby="identity-note-hint"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <p id="identity-note-hint">{QUESTIONS_COPY.noteHint}</p>
        </div>
      )}
      <ErrorNotice
        message={
          save.isError
            ? apiErrorMessage(save.error, QUESTIONS_COPY.failed)
            : null
        }
      />
      <div>
        <button
          type="button"
          className="claims-btn claims-btn-primary"
          disabled={!input || save.isPending}
          onClick={() => input && save.mutate(input)}
        >
          {save.isPending ? QUESTIONS_COPY.saving : QUESTIONS_COPY.button}
        </button>
      </div>
    </Screen>
  );
}
