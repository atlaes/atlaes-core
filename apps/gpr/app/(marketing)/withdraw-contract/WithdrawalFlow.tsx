'use client';

/**
 * The withdrawal function. Signed out: sign in by e-mail link and come
 * back here (GPR customers never see their claim ID, so the e-mail link is
 * how they identify themselves), or withdraw by e-mail. Signed in: the
 * account's contract, the stored declaration, then one confirm button.
 */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/contexts/AuthContext';
import { claimsApi } from '@/lib/claims-api';
import { linkParts } from '@/lib/other-site';
import {
  apiErrorMessage,
  confirmWithdrawal,
  declarationParagraphs,
  formatContractDate,
  identifyWithdrawal,
  pickWithdrawalClaim,
  type WithdrawalContract,
} from '@/lib/withdrawal-api';
import {
  DRV_INSTITUTION,
  PATH,
  REFUND_EMAIL,
  WITHDRAW_COPY as T,
} from '@/content/pages/withdraw-contract';

type Phase =
  | { kind: 'loading' }
  | { kind: 'signin' }
  /** `elsewhere`: their contract is with the other service. */
  | { kind: 'none'; elsewhere: string | null }
  | { kind: 'load-error' }
  | { kind: 'confirm'; contract: WithdrawalContract }
  | { kind: 'success'; contract: WithdrawalContract };

function MailUs() {
  return (
    <p className="mk-wd-mail">
      <a href={'mailto:' + REFUND_EMAIL}>{REFUND_EMAIL}</a>
    </p>
  );
}

function LinkedText({ text }: { text: string }) {
  return (
    <>
      {linkParts(text).map((p) =>
        p.href ? (
          <a key={p.text} href={p.href}>
            {p.text}
          </a>
        ) : (
          p.text
        )
      )}
    </>
  );
}

export function WithdrawalFlow() {
  const { user, isLoading, isAuthenticated } = useAuth();
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    if (!isAuthenticated || !user) {
      setPhase({ kind: 'signin' });
      return;
    }
    setPhase({ kind: 'loading' });
    try {
      const { claims, otherSite } = await claimsApi.getClaimList();
      const claimId = pickWithdrawalClaim(claims);
      if (!claimId) {
        setPhase({ kind: 'none', elsewhere: otherSite?.withdrawal ?? null });
        return;
      }
      const fullName = [user.profile?.firstName, user.profile?.lastName]
        .filter(Boolean)
        .join(' ')
        .trim();
      const contract = await identifyWithdrawal({
        fullName: fullName || user.email,
        email: user.email,
        claimId,
        pensionTypeOrInstitution: DRV_INSTITUTION,
      });
      setPhase({ kind: 'confirm', contract });
    } catch {
      setPhase({ kind: 'load-error' });
    }
  }, [isAuthenticated, user]);

  useEffect(() => {
    if (!isLoading) void load();
  }, [isLoading, load]);

  async function onConfirm(contract: WithdrawalContract) {
    setError('');
    setSubmitting(true);
    try {
      const done = await confirmWithdrawal({
        claimId: contract.claimId,
        pensionTypeOrInstitution:
          contract.pensionTypeOrInstitution || DRV_INSTITUTION,
        fullName: contract.fullName || undefined,
        email: contract.email || undefined,
      });
      setPhase({ kind: 'success', contract: done });
    } catch (err) {
      setError(apiErrorMessage(err) || T.confirmError);
    } finally {
      setSubmitting(false);
    }
  }

  if (phase.kind === 'loading') {
    return (
      <div className="mk-flow-card mk-wd-card" role="status">
        <p className="mk-flow-sub mk-wd-loading">{T.loading}</p>
      </div>
    );
  }

  if (phase.kind === 'signin') {
    return (
      <div className="mk-wd-stack">
        <div className="mk-flow-card mk-wd-card">
          <h2 className="mk-flow-title">{T.signInTitle}</h2>
          <p className="mk-p">{T.signInText}</p>
          <Link
            href={'/auth?redirect=' + encodeURIComponent(PATH)}
            className="mk-pill mk-pill-primary mk-pill-lg"
          >
            {T.signInCta}
            <span className="mk-pill-arrow" aria-hidden="true">
              ››
            </span>
          </Link>
        </div>
        <div className="mk-flow-card mk-wd-card mk-wd-quiet">
          <h2 className="mk-wd-h3">{T.noSignInTitle}</h2>
          <p className="mk-p">{T.noSignInText}</p>
          <MailUs />
        </div>
      </div>
    );
  }

  if (phase.kind === 'none' || phase.kind === 'load-error') {
    const none = phase.kind === 'none';
    return (
      <div className="mk-flow-card mk-wd-card">
        <h2 className="mk-flow-title">
          {none ? T.noClaimTitle : T.loadErrorTitle}
        </h2>
        {none && phase.elsewhere ? (
          <p className="mk-p">
            <LinkedText text={phase.elsewhere} />
          </p>
        ) : null}
        <p className="mk-p">{none ? T.noClaimText : T.loadErrorText}</p>
        <MailUs />
        {none ? null : (
          <button
            type="button"
            className="mk-pill mk-pill-secondary mk-pill-lg"
            onClick={() => void load()}
          >
            {T.retry}
          </button>
        )}
      </div>
    );
  }

  const { contract } = phase;

  if (phase.kind === 'success') {
    return (
      <div className="mk-flow-card mk-wd-card" role="status">
        <h2 className="mk-flow-title">{T.successTitle}</h2>
        <p className="mk-p">{T.successText}</p>
        <p className="mk-p">
          {T.successEmail} <strong>{contract.email}</strong>.
        </p>
        {contract.applicationAlreadySubmitted ? (
          <p className="mk-p">{T.successSubmitted}</p>
        ) : null}
        <Link href="/account" className="mk-pill mk-pill-primary mk-pill-lg">
          {T.backToAccount}
        </Link>
      </div>
    );
  }

  const rows: [string, string][] = [
    [T.details.fullName, contract.fullName || '—'],
    [T.details.email, contract.email],
    [T.details.claimId, contract.claimId],
    [T.details.institution, contract.pensionTypeOrInstitution || '—'],
    [T.details.contractDate, formatContractDate(contract.contractDate)],
  ];

  return (
    <div className="mk-flow-card mk-wd-card">
      <h2 className="mk-flow-title">{T.confirmTitle}</h2>
      <p className="mk-flow-sub mk-wd-sub">{T.confirmSub}</p>

      <dl className="mk-wd-details">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>

      <div className="mk-wd-declaration">
        <p className="mk-field-label">{T.declarationLabel}</p>
        {declarationParagraphs(contract.declarationText).map((p) => (
          <p key={p} className="mk-p">
            {p}
          </p>
        ))}
      </div>

      {contract.alreadyWithdrawn ? (
        <p className="mk-wd-notice" role="status">
          {T.alreadyWithdrawn}
        </p>
      ) : null}
      {error ? (
        <p className="mk-field-error" role="alert">
          <LinkedText text={error} />
        </p>
      ) : null}

      <button
        type="button"
        className="mk-pill mk-pill-primary mk-pill-lg"
        disabled={submitting || contract.alreadyWithdrawn}
        onClick={() => void onConfirm(contract)}
      >
        {submitting ? T.confirming : T.confirm}
      </button>
      <Link href="/account" className="mk-wd-keep">
        {T.keep}
      </Link>
    </div>
  );
}
