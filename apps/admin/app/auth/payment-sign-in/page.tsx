'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import { CodeInput } from '@/components/auth/CodeInput';
import {
  FootNote,
  LinkButton,
  PrimaryButton,
  SecondaryButton,
  StepCard,
  fieldInputClass,
} from '@/components/auth/PortalAuthChrome';
import { copyText } from '@/components/portal/ui';
import {
  TwoFactorApiError,
  clearChallenge,
  confirmEnrolment,
  getTwoFactorStatus,
  loadChallenge,
  startEnrolment,
  storeSession,
  verifyCode,
  verifyRecoveryCode,
  type PortalChallenge,
} from '@/lib/two-factor-api';
import {
  paymentSignIn,
  paymentTarget,
  signInProblem,
} from '@/lib/summitfx-portal-rules';

/**
 * Sign-in of the payment portal: e-mail link, then the code of the
 * authenticator app; the same steps and server routes as the law-firm
 * portal (auth/portal-sign-in), in English.
 */
type Phase = 'loading' | 'email' | 'code' | 'enrol' | 'recovery';

export default function PaymentSignInPage() {
  const router = useRouter();
  const params = useSearchParams();
  const next = paymentTarget(params.get('next')) ?? '/summitfx';
  const { requestMagicLink } = useAuth();
  const [phase, setPhase] = useState<Phase>('loading');
  const [challenge, setChallenge] = useState<PortalChallenge | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(
    params.get('reason') === 'expired'
      ? 'Your session has ended. Please sign in again.'
      : null
  );

  useEffect(() => {
    document.title = 'Sign in · Payment portal';
    const pending = loadChallenge();
    if (
      pending &&
      new Date(pending.challengeExpiresAt).getTime() > Date.now()
    ) {
      setChallenge(pending);
      setPhase(pending.enrolmentRequired ? 'enrol' : 'code');
      return;
    }
    clearChallenge();
    if (!localStorage.getItem('accessToken')) {
      setPhase('email');
      return;
    }
    getTwoFactorStatus(null)
      .then((s) => setPhase(s.enrolled ? 'code' : 'enrol'))
      .catch(() => setPhase('email'));
  }, []);

  const finish = () => window.location.replace(next);
  const startOver = (message: string | null) => {
    clearChallenge();
    setChallenge(null);
    setNotice(message);
    setPhase('email');
  };

  const send = async (email: string): Promise<boolean> => {
    const { magicLink } = await requestMagicLink(email, next);
    // Local development returns the link instead of mailing it.
    const token = magicLink
      ? new URL(magicLink).searchParams.get('token')
      : null;
    if (!token) return false;
    router.push(
      `/auth/magic-link?token=${token}&redirect=${encodeURIComponent(next)}`
    );
    return true;
  };

  return (
    <div className="min-h-screen bg-white text-[#181818]">
      <header className="flex min-h-[72px] items-center border-b border-[#f1f1f1] px-4 text-[15px] font-extrabold text-[#002691] sm:px-10">
        Germany Pension Refund · Payment portal
      </header>
      <main className="mx-auto flex w-full max-w-[520px] px-4 pb-24 pt-12">
        {phase === 'email' && <EmailCard notice={notice} send={send} />}
        {phase === 'code' && (
          <CodeCard
            challenge={challenge}
            onDone={finish}
            onStartOver={startOver}
          />
        )}
        {phase === 'enrol' && (
          <SetUpCard
            challenge={challenge}
            onEnrolled={(list) => {
              setCodes(list);
              setPhase('recovery');
            }}
            onAlreadyEnrolled={() => setPhase('code')}
            onStartOver={startOver}
          />
        )}
        {phase === 'recovery' && (
          <RecoveryCard codes={codes} onContinue={finish} />
        )}
      </main>
    </div>
  );
}

function EmailCard({
  notice,
  send,
}: {
  notice: string | null;
  send: (email: string) => Promise<boolean>;
}) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (!(await send(email.trim()))) setSent(true);
    } catch {
      setError('The link could not be sent. Please try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <StepCard
      step="Step 1 of 2"
      title="Sign in"
      intro="Enter your e-mail address. You get a link that works once."
      labelledBy="payment-sign-in"
    >
      <form className="flex w-full flex-col gap-5" onSubmit={submit}>
        <label className="flex w-full flex-col gap-2">
          <span className="text-[13px] font-semibold">E-mail address</span>
          <input
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={fieldInputClass}
          />
        </label>
        <PrimaryButton type="submit" disabled={busy}>
          {busy ? 'Sending…' : 'Send sign-in link'}
        </PrimaryButton>
      </form>
      {error ? (
        <FootNote tone="error" role="alert">
          {error}
        </FootNote>
      ) : sent ? (
        <FootNote tone="body" role="status">
          If this address has access, a link is on its way. Please check your
          inbox.
        </FootNote>
      ) : (
        notice && (
          <FootNote tone="body" role="status">
            {notice}
          </FootNote>
        )
      )}
      <FootNote>
        Access is by invitation only. Every access to payment details is
        recorded.
      </FootNote>
    </StepCard>
  );
}

/** Runs one check of a code; an expired sign-in starts over. */
function useCheck(onStartOver: (message: string | null) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await work();
      return true;
    } catch (err) {
      const e = err instanceof TwoFactorApiError ? err : null;
      const text = signInProblem(e?.code, e?.status, e?.attemptsLeft);
      if (e?.code === 'challenge_invalid') onStartOver(text);
      else setError(text);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

function CodeCard({
  challenge,
  onDone,
  onStartOver,
}: {
  challenge: PortalChallenge | null;
  onDone: () => void;
  onStartOver: (message: string | null) => void;
}) {
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const { busy, error, setError, run } = useCheck(onStartOver);
  const ready = recovery ? code.trim().length >= 12 : code.length === 6;
  const submit = async (value = code) => {
    if (busy) return;
    const ok = await run(async () => {
      storeSession(
        recovery
          ? await verifyRecoveryCode(challenge, value)
          : await verifyCode(challenge, value)
      );
      onDone();
    });
    if (!ok && !recovery) setCode('');
  };
  return (
    <StepCard
      step="Step 2 of 2"
      title={recovery ? 'Enter a recovery code' : 'Enter your code'}
      intro={
        recovery
          ? 'Use one of the codes you saved during the set-up. Each code works once.'
          : 'Enter the six-digit code from your authenticator app.'
      }
      labelledBy="payment-code"
    >
      <form
        className="flex w-full flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) submit();
        }}
      >
        {recovery ? (
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            autoComplete="off"
            spellCheck={false}
            placeholder="XXXX-XXXX-XXXX"
            aria-label="Recovery code"
            className={`${fieldInputClass} font-mono`}
          />
        ) : (
          <CodeInput
            value={code}
            onChange={(v) => {
              setCode(v);
              if (v) setError(null);
            }}
            onComplete={(v) => submit(v)}
            disabled={busy}
            invalid={!!error}
            autoFocus
            label="Code"
            digitLabel="Digit"
          />
        )}
        {error && (
          <FootNote tone="error" role="alert">
            {error}
          </FootNote>
        )}
        <PrimaryButton type="submit" disabled={!ready || busy}>
          {busy ? 'Checking…' : 'Sign in'}
        </PrimaryButton>
      </form>
      <FootNote>
        <LinkButton
          onClick={() => {
            setRecovery(!recovery);
            setCode('');
            setError(null);
          }}
        >
          {recovery ? 'Use the authenticator app' : 'Use a recovery code'}
        </LinkButton>
        {' · '}
        <LinkButton onClick={() => onStartOver(null)}>
          Ask for a new link
        </LinkButton>
      </FootNote>
    </StepCard>
  );
}

function SetUpCard({
  challenge,
  onEnrolled,
  onAlreadyEnrolled,
  onStartOver,
}: {
  challenge: PortalChallenge | null;
  onEnrolled: (recoveryCodes: string[]) => void;
  onAlreadyEnrolled: () => void;
  onStartOver: (message: string | null) => void;
}) {
  const [setup, setSetup] = useState<{
    qrSvg: string;
    manualKey: string;
  } | null>(null);
  const [failed, setFailed] = useState(false);
  const [code, setCode] = useState('');
  const { busy, error, setError, run } = useCheck(onStartOver);

  useEffect(() => {
    let cancelled = false;
    startEnrolment(challenge)
      .then((r) => !cancelled && setSetup(r))
      .catch((err) => {
        if (cancelled) return;
        const problem = err instanceof TwoFactorApiError ? err.code : undefined;
        if (problem === 'already_enrolled') onAlreadyEnrolled();
        else if (problem === 'challenge_invalid')
          onStartOver(signInProblem(problem, undefined));
        else setFailed(true);
      });
    return () => {
      cancelled = true;
    };
    // Start once: a new secret replaces the unconfirmed one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = async (value = code) => {
    if (busy) return;
    const ok = await run(async () => {
      const { recoveryCodes, ...session } = await confirmEnrolment(
        challenge,
        value
      );
      storeSession(session);
      onEnrolled(recoveryCodes);
    });
    if (!ok) setCode('');
  };
  return (
    <StepCard
      step="Step 2 of 2"
      title="Set up your authenticator app"
      intro="Scan the QR code with an authenticator app, then enter the code it shows."
      labelledBy="payment-set-up"
    >
      {setup ? (
        <>
          {/* Drawn by our own server. */}
          <img
            src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(setup.qrSvg)}`}
            alt="QR code for your authenticator app"
            width={168}
            height={168}
            className="rounded-[10px] border border-[#c6c6c6]"
          />
          <p className="text-[13px] font-semibold">
            Cannot scan it? Enter this key:{' '}
            <code className="break-all font-mono font-normal">
              {setup.manualKey}
            </code>
          </p>
        </>
      ) : (
        <FootNote tone={failed ? 'error' : 'body'} role="status">
          {failed
            ? 'The set-up could not be started. Please reload the page.'
            : 'Loading…'}
        </FootNote>
      )}
      <form
        className="flex w-full flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (code.length === 6) submit();
        }}
      >
        <CodeInput
          value={code}
          onChange={(v) => {
            setCode(v);
            if (v) setError(null);
          }}
          onComplete={(v) => submit(v)}
          disabled={!setup || busy}
          invalid={!!error}
          label="Code"
          digitLabel="Digit"
        />
        {error && (
          <FootNote tone="error" role="alert">
            {error}
          </FootNote>
        )}
        <PrimaryButton
          type="submit"
          disabled={!setup || busy || code.length !== 6}
        >
          {busy ? 'Checking…' : 'Continue'}
        </PrimaryButton>
      </form>
    </StepCard>
  );
}

function RecoveryCard({
  codes,
  onContinue,
}: {
  codes: string[];
  onContinue: () => void;
}) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <StepCard
      step="Set-up complete"
      title="Save your recovery codes"
      intro="If you lose your authenticator app, each of these codes signs you in once. They are shown only now."
      labelledBy="payment-recovery"
    >
      <ul className="grid w-full grid-cols-2 gap-2">
        {codes.map((c) => (
          <li
            key={c}
            className="rounded-[10px] border border-[#c6c6c6] px-3 py-2 text-center font-mono text-[14px]"
          >
            {c}
          </li>
        ))}
      </ul>
      <SecondaryButton
        type="button"
        onClick={async () => setCopied(await copyText(codes.join('\n')))}
      >
        {copied ? 'Copied' : 'Copy the codes'}
      </SecondaryButton>
      {copied === false && (
        <FootNote tone="error" role="alert">
          Could not copy. Please write the codes down.
        </FootNote>
      )}
      <label className="flex items-start gap-3 text-[15px] text-[#4b4f58]">
        <input
          type="checkbox"
          className="mt-1"
          checked={saved}
          onChange={(e) => setSaved(e.target.checked)}
        />
        I have saved the codes in a safe place.
      </label>
      <PrimaryButton type="button" disabled={!saved} onClick={onContinue}>
        Open the payment portal
      </PrimaryButton>
    </StepCard>
  );
}
