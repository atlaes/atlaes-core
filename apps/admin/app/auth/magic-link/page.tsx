'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { homeForRole, useAuth } from '@/contexts/AuthContext';
import { useGermanDocument } from '@/components/portal/use-german-document';
import { portalTarget } from '@/lib/portal/document-lang';
import { LINK_EXPIRED, NO_ACCESS, signInLinkError } from '@/lib/portal/errors';
import { PORTAL_DESCRIPTION } from '@/lib/portal/metadata';
import { paymentSignIn, paymentTarget } from '@/lib/summitfx-portal-rules';

/** Staff and the law firm share this page; portal links are German. */
const TEXT = {
  en: {
    verifying: 'Verifying your magic link...',
    failedTitle: 'Verification Failed',
    back: 'Back to Login',
    title: 'Continue to your account',
    intro:
      'This sign-in link works once and expires 15 minutes after it was sent.',
    signIn: 'Sign in',
  },
  de: {
    verifying: 'Anmeldelink wird geprüft …',
    failedTitle: 'Anmeldung nicht möglich',
    back: 'Neuen Link anfordern',
    title: 'Im Kanzleiportal anmelden',
    intro:
      'Dieser Anmeldelink ist 15 Minuten gültig und kann nur einmal verwendet werden.',
    signIn: 'Anmelden',
  },
};

export default function MagicLinkPage() {
  const { verifyMagicLink, isAuthenticated, user, error: authError } =
    useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const portalNext = portalTarget(searchParams.get('redirect'));
  const paymentNext = paymentTarget(searchParams.get('redirect'));
  const t = TEXT[portalNext ? 'de' : 'en'];
  useGermanDocument(!!portalNext);
  useEffect(() => {
    if (!portalNext) return;
    document.title = 'Anmelden · Kanzleiportal';
    document
      .querySelector('meta[name="description"]')
      ?.setAttribute('content', PORTAL_DESCRIPTION);
  }, [portalNext]);
  const [error, setError] = useState<string | null>(null);
  const [portalFailure, setPortalFailure] = useState({
    text: LINK_EXPIRED,
    retry: false,
  });
  const [verifying, setVerifying] = useState(false);
  // A link works once. Mail scanners open links, some running the page's
  // scripts, so the page signs in only on the visitor's click: a scanner
  // must not use the link up before the client gets to it.
  const [confirmed, setConfirmed] = useState(false);
  // One attempt per token: a second call would be refused as used.
  const tried = useRef<string | null>(null);
  // Counts up on "Erneut versuchen", which runs the check again.
  const [attempt, setAttempt] = useState(0);
  const token = searchParams.get('token');

  useEffect(() => {
    if (!token) {
      setError('No token provided');
      return;
    }
    if (!confirmed || tried.current === token) return;
    tried.current = token;
    setVerifying(true);

    const verify = async () => {
      try {
        const result = await verifyMagicLink(token);
        // Law-firm accounts finish with the 6-digit code.
        if (result?.twoFactorRequired) {
          router.replace(
            paymentNext
              ? paymentSignIn(paymentNext)
              : portalNext
                ? `/auth/portal-sign-in?next=${encodeURIComponent(portalNext)}`
                : '/auth/portal-sign-in'
          );
          return;
        }
        // If authError is set after verify, it means role check failed
      } catch (err: any) {
        setPortalFailure(signInLinkError(err.status));
        setError(err.message);
      } finally {
        setVerifying(false);
      }
    };

    verify();
  }, [
    token,
    confirmed,
    attempt,
    verifyMagicLink,
    router,
    portalNext,
    paymentNext,
  ]);

  useEffect(() => {
    if (confirmed && !verifying && isAuthenticated) {
      // An admin who asked for the link on the portal login goes on to the
      // portal's authenticator step, not to the admin home.
      router.replace(
        portalNext
          ? `/auth/portal-sign-in?next=${encodeURIComponent(portalNext)}`
          : homeForRole(user?.role)
      );
    }
  }, [confirmed, verifying, isAuthenticated, user?.role, router, portalNext]);

  if (verifying) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="text-center">
          <div className="mx-auto h-8 w-8 animate-spin rounded-full border-4 border-brand-accent border-t-transparent" />
          <p className="mt-4 text-sm text-gray-500">
            {t.verifying}
          </p>
        </div>
      </div>
    );
  }

  if (error || authError) {
    return (
      <div className="flex min-h-screen items-center justify-center px-4">
        <div className="w-full max-w-md rounded-xl border border-gray-200 bg-white p-8 text-center shadow-sm">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-red-100">
            <svg className="h-6 w-6 text-red-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </div>
          <h2 className="text-lg font-semibold text-gray-900">
            {t.failedTitle}
          </h2>
          <p className="mt-2 text-sm text-gray-500">
            {!portalNext
              ? error || authError
              : error
                ? portalFailure.text
                : NO_ACCESS}
          </p>
          {portalNext && error && portalFailure.retry && (
            <button
              type="button"
              onClick={() => {
                tried.current = null;
                setError(null);
                setAttempt((n) => n + 1);
              }}
              className="mr-3 mt-4 rounded-lg border border-brand-dark px-4 py-2 text-sm font-medium text-brand-dark hover:bg-gray-50"
            >
              Erneut versuchen
            </button>
          )}
          <button
            onClick={() =>
              router.push(
                portalNext
                  ? `/auth/portal-sign-in?next=${encodeURIComponent(portalNext)}`
                  : paymentNext
                    ? paymentSignIn(paymentNext)
                    : '/'
              )
            }
            className="mt-4 rounded-lg bg-brand-dark px-4 py-2 text-sm font-medium text-white hover:bg-opacity-90"
          >
            {t.back}
          </button>
        </div>
      </div>
    );
  }

  if (!confirmed) {
    return (
      <div className="flex min-h-screen items-center justify-center px-4">
        <div className="w-full max-w-md rounded-xl border border-gray-200 bg-white p-8 text-center shadow-sm">
          <h2 className="text-lg font-semibold text-gray-900">
            {t.title}
          </h2>
          <p className="mt-2 text-sm text-gray-500">{t.intro}</p>
          <button
            type="button"
            onClick={() => setConfirmed(true)}
            className="mt-4 w-full rounded-lg bg-brand-dark px-4 py-2 text-sm font-medium text-white hover:bg-opacity-90"
          >
            {t.signIn}
          </button>
        </div>
      </div>
    );
  }

  return null;
}
