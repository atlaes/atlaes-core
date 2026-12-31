'use client';

/** Asks for a click: mail programs open links by themselves. */
import { useEffect, useState } from 'react';
import { isBadLink, optOutOfReviews, optOutToken } from '@/lib/review-opt-out';

type State = 'loading' | 'ready' | 'saving' | 'done' | 'error' | 'invalid';

export function OptOutCard() {
  const [token, setToken] = useState<string | null>(null);
  const [state, setState] = useState<State>('loading');

  useEffect(() => {
    const found = optOutToken(window.location.hash);
    setToken(found);
    setState(found ? 'ready' : 'invalid');
  }, []);

  async function confirm() {
    if (!token) return;
    setState('saving');
    try {
      await optOutOfReviews(token);
      setState('done');
    } catch (error) {
      setState(isBadLink(error) ? 'invalid' : 'error');
    }
  }

  if (state === 'done')
    return (
      <div className="mk-flow-card" role="status">
        <p className="mk-flow-title">Thank you, we have noted this</p>
        <p className="mk-p">We will not ask you for a review again.</p>
      </div>
    );
  if (state === 'invalid')
    return (
      <div className="mk-flow-card" role="alert">
        <p className="mk-flow-title">This link does not work</p>
        <p className="mk-p">
          Please reply to the e-mail you received, and we will make sure that
          you are not asked again.
        </p>
      </div>
    );
  return (
    <div className="mk-flow-card">
      <p className="mk-flow-title">Don’t ask me for a review</p>
      <p className="mk-p">
        Confirm this, and we will send you no more e-mails asking for a review.
      </p>
      {state === 'error' && (
        <p className="mk-p" role="alert">
          That did not work. Please try again in a moment.
        </p>
      )}
      <button
        type="button"
        className="mk-btn"
        disabled={state === 'loading' || state === 'saving'}
        onClick={confirm}
      >
        {state === 'saving' ? 'Saving…' : 'Confirm'}
      </button>
    </div>
  );
}
