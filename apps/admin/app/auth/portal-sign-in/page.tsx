'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import { CodeInput } from '@/components/auth/CodeInput';
import {
  FootNote,
  LinkButton,
  PortalAuthTopBar,
  PrimaryButton,
  StepCard,
  fieldInputClass,
} from '@/components/auth/PortalAuthChrome';
import {
  EnrolmentCard,
  RecoveryCodesCard,
} from '@/components/auth/PortalEnrolment';
import {
  PortalChallenge,
  TwoFactorApiError,
  clearChallenge,
  getTwoFactorStatus,
  loadChallenge,
  storeSession,
  verifyCode,
  verifyRecoveryCode,
} from '@/lib/two-factor-api';
import { useGermanDocument } from '@/components/portal/use-german-document';
import { SESSION_EXPIRED, twoFactorError } from '@/lib/portal/errors';
import { newCodeIn } from '@/lib/portal/format';

/**
 * Law-firm portal sign-in with two-factor authentication
 * (Figma 01 · Sign-in with 2FA, 1030:5131).
 *
 * Step 1: work e-mail → sign-in link (the existing magic link). The link
 * lands on /auth/magic-link, which for law-firm accounts stores a 2FA
 * challenge and comes back here.
 * Step 2: six-digit code from the authenticator app — or, the first time,
 * set-up with QR code and recovery codes.
 * Admins who open the portal with an ordinary admin session come here via
 * the API's 403 "two_factor_required" and step up with their access token.
 */
type Phase = 'loading' | 'email' | 'code' | 'enrol' | 'recovery';

function remaining(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function safeNext(next: string | null): string {
  return next && next.startsWith('/portal') ? next : '/portal';
}

export default function PortalSignInPage() {
  useGermanDocument();
  const router = useRouter();
  const searchParams = useSearchParams();
  const next = safeNext(searchParams.get('next'));
  const sessionExpired = searchParams.get('reason') === 'expired';
  const { requestMagicLink, logout } = useAuth();

  const [phase, setPhase] = useState<Phase>('loading');
  const [challenge, setChallenge] = useState<PortalChallenge | null>(null);
  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);

  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);

  // Where are we? Pending challenge → step 2; admin session → step-up.
  useEffect(() => {
    const pending = loadChallenge();
    if (pending && new Date(pending.challengeExpiresAt).getTime() > Date.now()) {
      setChallenge(pending);
      setEmail(pending.email);
      setPhase(pending.enrolmentRequired ? 'enrol' : 'code');
      return;
    }
    clearChallenge();
    const hasSession =
      typeof window !== 'undefined' && !!localStorage.getItem('accessToken');
    if (!hasSession) {
      setPhase('email');
      return;
    }
    getTwoFactorStatus(null)
      .then((s) => {
        setEmail(s.email);
        setPhase(s.enrolled ? 'code' : 'enrol');
      })
      .catch(() => setPhase('email'));
  }, []);

  // Countdown: the sign-in challenge, or (step-up) the current 30-s code.
  useEffect(() => {
    if (phase !== 'code' && phase !== 'enrol') return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [phase]);

  const msLeft = useMemo(() => {
    if (challenge) return new Date(challenge.challengeExpiresAt).getTime() - now;
    return 30_000 - (now % 30_000);
  }, [challenge, now]);

  useEffect(() => {
    if (challenge && msLeft <= 0 && !expired && phase !== 'recovery') {
      setExpired(true);
      setCodeError(SESSION_EXPIRED);
    }
  }, [challenge, msLeft, expired, phase]);

  const finish = useCallback(() => {
    window.location.replace(next);
  }, [next]);

  const sendLink = async (target: string) => {
    setSending(true);
    setEmailError(null);
    try {
      const result = await requestMagicLink(target, next);
      // Local development returns the link instead of e-mailing it.
      if (result.magicLink) {
        const token = new URL(result.magicLink).searchParams.get('token');
        if (token) {
          router.push(
            `/auth/magic-link?token=${token}&redirect=${encodeURIComponent(next)}`
          );
          return;
        }
      }
      setSentTo(target);
    } catch {
      setEmailError(
        'Der Anmeldelink konnte nicht versandt werden. Bitte versuchen Sie es erneut.'
      );
    } finally {
      setSending(false);
    }
  };

  const resend = async () => {
    clearChallenge();
    setChallenge(null);
    setExpired(false);
    setCode('');
    setCodeError(null);
    setPhase('email');
    if (email) await sendLink(email);
  };

  const signOut = () => {
    clearChallenge();
    logout();
    setChallenge(null);
    setEmail('');
    setSentTo(null);
    setCode('');
    setCodeError(null);
    setExpired(false);
    setPhase('email');
  };

  const handleApiError = (err: unknown) => {
    if (err instanceof TwoFactorApiError && err.code === 'challenge_invalid')
      setExpired(true);
    setCodeError(twoFactorError(err));
  };

  const submitCode = async (value = code) => {
    if (verifying || expired) return;
    if (useRecovery ? recoveryCode.trim().length < 12 : value.length !== 6) {
      setCodeError(
        useRecovery
          ? 'Bitte geben Sie einen Wiederherstellungscode ein.'
          : 'Bitte geben Sie den sechsstelligen Code ein.'
      );
      return;
    }
    setVerifying(true);
    setCodeError(null);
    try {
      const session = useRecovery
        ? await verifyRecoveryCode(challenge, recoveryCode)
        : await verifyCode(challenge, value);
      storeSession(session);
      finish();
    } catch (err) {
      handleApiError(err);
      if (!useRecovery) setCode('');
      setVerifying(false);
    }
  };

  if (phase === 'loading') {
    return (
      <div className="min-h-screen bg-white">
        <PortalAuthTopBar />
      </div>
    );
  }

  const step2Active = phase === 'code';
  const codeLine = challenge ? (
    <>
      Gültig noch {remaining(msLeft)} Minuten ·{' '}
      <LinkButton onClick={resend} disabled={sending}>
        Neuen Link anfordern
      </LinkButton>
    </>
  ) : (
    <>{newCodeIn(msLeft)}</>
  );

  return (
    <div className="min-h-screen bg-white text-[#181818]">
      <PortalAuthTopBar
        email={phase === 'email' ? null : email}
        onSignOut={phase === 'email' ? undefined : signOut}
      />
      <main className="flex w-full flex-col items-center px-4 pb-24 pt-12 sm:px-6">
        <div className="flex w-full max-w-[960px] flex-col gap-8 lg:flex-row lg:items-start">
          {/* Step 1 · Magic link (1030:5143) */}
          <StepCard
            step="Schritt 1 von 2"
            title="Anmelden"
            intro="Geben Sie Ihre E-Mail-Adresse ein. Sie erhalten einen einmalig gültigen Anmeldelink."
            labelledBy="portal-step-1"
          >
            <form
              className="flex w-full flex-col gap-5"
              // The browser's own message would be in the browser's language.
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
                  setEmailError('Bitte geben Sie eine gültige E-Mail-Adresse ein.');
                  return;
                }
                // From step 2 this starts over with a fresh link.
                if (phase === 'email') sendLink(email.trim());
                else resend();
              }}
            >
              <label className="flex w-full flex-col gap-2">
                <span className="text-[13px] font-semibold leading-[1.4] text-[#181818]">
                  E-Mail-Adresse
                </span>
                <input
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  disabled={phase === 'recovery'}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@kanzlei.de"
                  className={fieldInputClass}
                />
              </label>
              <PrimaryButton type="submit" disabled={phase === 'recovery' || sending}>
                {sending ? 'Wird gesendet …' : 'Anmeldelink anfordern'}
              </PrimaryButton>
            </form>
            {sessionExpired && phase === 'email' && !sentTo && !emailError && (
              <FootNote tone="body" role="status">
                {SESSION_EXPIRED}
              </FootNote>
            )}
            {emailError && (
              <FootNote tone="error" role="alert">
                {emailError}
              </FootNote>
            )}
            {sentTo && phase === 'email' && (
              <FootNote tone="body" role="status">
                Bitte prüfen Sie Ihr E-Mail-Postfach.
              </FootNote>
            )}
            <FootNote>
              Der Zugang ist auf eingeladene Personen der Kanzlei beschränkt.
              Jeder Download wird protokolliert (Benutzer, Zeit, IP-Adresse).
            </FootNote>
          </StepCard>

          {phase === 'enrol' ? (
            <EnrolmentCard
              challenge={challenge}
              countdown={codeLine}
              expired={expired}
              expiredMessage={codeError}
              onAlreadyEnrolled={() => setPhase('code')}
              onEnrolled={(session, codes) => {
                storeSession(session);
                setRecoveryCodes(codes);
                setPhase('recovery');
              }}
            />
          ) : phase === 'recovery' && recoveryCodes ? (
            <RecoveryCodesCard codes={recoveryCodes} onContinue={finish} />
          ) : (
            /* Step 2 · 6-digit code (1030:5154) */
            <StepCard
              step="Schritt 2 von 2"
              title={useRecovery
                  ? 'Wiederherstellungscode eingeben'
                  : 'Bestätigungscode eingeben'}
              intro={
                useRecovery
                  ? 'Verwenden Sie einen der Codes, die Sie bei der Einrichtung gespeichert haben. Jeder Code ist einmal gültig.'
                  : 'Geben Sie den Code aus Ihrer Authenticator-App ein.'
              }
              muted={!step2Active}
              labelledBy="portal-step-2"
            >
              <form
                className="flex w-full flex-col gap-5"
                onSubmit={(e) => {
                  e.preventDefault();
                  submitCode();
                }}
              >
                {useRecovery ? (
                  <input
                    value={recoveryCode}
                    onChange={(e) => setRecoveryCode(e.target.value.toUpperCase())}
                    disabled={!step2Active || expired}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="XXXX-XXXX-XXXX"
                    aria-label="Wiederherstellungscode"
                    aria-invalid={!!codeError || undefined}
                    className={`${fieldInputClass} font-mono tracking-[0.08em] ${codeError ? 'border-[#b42318]' : ''}`}
                  />
                ) : (
                  <CodeInput
                    value={code}
                    onChange={(v) => {
                      setCode(v);
                      if (codeError && !expired) setCodeError(null);
                    }}
                    onComplete={(v) => submitCode(v)}
                    disabled={!step2Active || expired || verifying}
                    invalid={!!codeError}
                    autoFocus={step2Active}
                  />
                )}
                {step2Active && <FootNote>{codeLine}</FootNote>}
                {codeError && (
                  <FootNote tone="error" role="alert">
                    {codeError}
                  </FootNote>
                )}
                <PrimaryButton
                  type="submit"
                  disabled={!step2Active || expired || verifying}
                >
                  {verifying ? 'Wird geprüft …' : 'Bestätigen'}
                </PrimaryButton>
              </form>
              <FootNote>
                {step2Active && (
                  <>
                    <LinkButton
                      onClick={() => {
                        setUseRecovery(!useRecovery);
                        setCodeError(expired ? codeError : null);
                      }}
                    >
                      {useRecovery
                        ? 'Code aus der Authenticator-App verwenden'
                        : 'Wiederherstellungscode verwenden'}
                    </LinkButton>
                    <br />
                  </>
                )}
                Probleme bei der Anmeldung? Bitte wenden Sie sich an ATLAES.
              </FootNote>
            </StepCard>
          )}
        </div>
      </main>
    </div>
  );
}
