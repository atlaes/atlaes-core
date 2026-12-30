'use client';

import React, { useEffect, useRef, useState, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '../../../contexts/AuthContext';
import { Loader2, CheckCircle, XCircle } from 'lucide-react';
import { takePostLoginRedirect } from '@/lib/post-login-redirect';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function MagicLinkPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { verifyMagicLink } = useAuth();
  const [status, setStatus] = useState<
    'ready' | 'loading' | 'success' | 'error'
  >('ready');
  // A link works once. Mail scanners open links, some running the page's
  // scripts, so the page signs in only on the visitor's click: a scanner
  // must not use the link up before the client gets to it.
  const [confirmed, setConfirmed] = useState(false);
  const [message, setMessage] = useState('');
  const token = searchParams?.get('token') ?? null;
  // The backend consumes the token on first use, so a second call (strict
  // mode's double effect, a re-render) would turn a successful sign-in into
  // "invalid token". Verify each token exactly once.
  const verifiedToken = useRef<string | null>(null);

  useEffect(() => {
    if (!token) {
      setStatus('error');
      setMessage('Invalid magic link - no token provided');
      return;
    }
    if (!confirmed) return;
    if (verifiedToken.current === token) return;
    verifiedToken.current = token;
    setStatus('loading');

    verifyMagicLink(token)
      .then(() => {
        setStatus('success');
        setMessage('Login successful! Taking you to your claims...');

        // The page the customer came from (/auth?redirect=), else /claims.
        // Read once: it is cleared on read.
        const next = takePostLoginRedirect();
        setTimeout(() => {
          router.replace(next);
        }, 2000);
      })
      .catch((error: any) => {
        setStatus('error');
        setMessage(error?.message || 'Magic link verification failed');
      });
  }, [token, confirmed, verifyMagicLink, router]);

  return (
    <div className="min-h-screen bg-gray-50 flex items-center justify-center py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-md w-full space-y-8">
        <div className="text-center">
          <h1 className="text-3xl font-bold text-gray-900 mb-2">
            Germany Pension Refund
          </h1>
          <p className="text-gray-600">Sign in to your account</p>
        </div>

        <div className="bg-white p-8 rounded-lg shadow-md text-center">
          {status === 'ready' && (
            <>
              <h2 className="text-xl font-semibold text-gray-900 mb-2">
                Continue to your account
              </h2>
              <p className="text-gray-600 mb-6">
                This sign-in link works once and expires 15 minutes after it was
                sent.
              </p>
              <button
                type="button"
                onClick={() => setConfirmed(true)}
                className="w-full bg-blue-600 text-white py-2 px-4 rounded-md hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
              >
                Sign in
              </button>
            </>
          )}

          {status === 'loading' && (
            <>
              <Loader2 className="animate-spin h-12 w-12 text-blue-600 mx-auto mb-4" />
              <h2 className="text-xl font-semibold text-gray-900 mb-2">
                Verifying Magic Link
              </h2>
              <p className="text-gray-600">
                Please wait while we verify your magic link...
              </p>
            </>
          )}

          {status === 'success' && (
            <>
              <CheckCircle className="h-12 w-12 text-green-600 mx-auto mb-4" />
              <h2 className="text-xl font-semibold text-gray-900 mb-2">
                Login Successful!
              </h2>
              <p className="text-gray-600 mb-4">{message}</p>
              <div className="animate-pulse">
                <p className="text-sm text-gray-500">Redirecting...</p>
              </div>
            </>
          )}

          {status === 'error' && (
            <>
              <XCircle className="h-12 w-12 text-red-600 mx-auto mb-4" />
              <h2 className="text-xl font-semibold text-gray-900 mb-2">
                Verification Failed
              </h2>
              <p className="text-gray-600 mb-4">{message}</p>
              <div className="space-y-3">
                <button
                  onClick={() => router.push('/auth')}
                  className="w-full bg-blue-600 text-white py-2 px-4 rounded-md hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
                >
                  Back to Login
                </button>
                <button
                  onClick={() => router.push('/auth?mode=magic-link')}
                  className="w-full bg-green-600 text-white py-2 px-4 rounded-md hover:bg-green-700 focus:outline-none focus:ring-2 focus:ring-green-500 focus:ring-offset-2"
                >
                  Request New Magic Link
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default function MagicLinkPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-gray-50 flex items-center justify-center">
          <div className="text-center">
            <Loader2 className="animate-spin h-8 w-8 text-blue-600 mx-auto mb-2" />
            <p className="text-gray-600">Loading...</p>
          </div>
        </div>
      }
    >
      <MagicLinkPageContent />
    </Suspense>
  );
}
