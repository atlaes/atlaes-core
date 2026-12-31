'use client';

import { useEffect, useState } from 'react';
import {
  asksForCode,
  cleanFriendCode,
  forgetFriendCode,
  getFriendCode,
  type CodeQuestion,
} from '@/lib/friend-referral';
import { getCodeQuestion, sendFriendCode } from '@/lib/friend-referral-api';
import { readStaffView } from '@/lib/staff-view';

/**
 * For a client who was referred by a friend: to add the code before the
 * order (`mayAdd`), or to confirm one that was given with their address.
 */
export function FriendCodeForm({ mayAdd }: { mayAdd: boolean }) {
  const [question, setQuestion] = useState<CodeQuestion | null>(null);
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'done'>('idle');
  const [error, setError] = useState('');

  const send = async (code: string) => {
    setState('sending');
    setError('');
    try {
      await sendFriendCode(code);
      forgetFriendCode();
      setState('done');
    } catch (e) {
      const res = (e as { response?: { data?: { error?: unknown } } }).response;
      const text = res?.data?.error;
      // Refused for good, unless the server was not reached.
      if (res) forgetFriendCode();
      setError(
        typeof text === 'string' ? text : 'That did not work. Please try again.'
      );
      setState('idle');
    }
  };

  useEffect(() => {
    let live = true;
    getCodeQuestion()
      .then((q) => live && setQuestion(q))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  // A code this person brought from the friend's link is sent at once; one
  // that only came with their address waits for them.
  const asks = asksForCode(question, mayAdd);
  useEffect(() => {
    if (!asks || !question) return;
    if (question.pending) setOpen(true);
    if (question.code) setValue(question.code);
    const code = getFriendCode();
    if (!code || readStaffView()) return;
    setValue(code);
    setOpen(true);
    void send(code);
  }, [asks, question]);

  if (!asks || !question) return null;
  if (state === 'done')
    return <p role="status">Thank you. Your friend’s code is saved.</p>;
  if (!open)
    return (
      <p>
        <button
          type="button"
          className="claims-btn claims-btn-secondary"
          onClick={() => setOpen(true)}
        >
          I have a friend’s code
        </button>
      </p>
    );
  const code = cleanFriendCode(value);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (code) void send(code);
      }}
    >
      {question.pending ? (
        <p>
          {question.code
            ? 'This friend’s code was given with your e-mail address. If it is the code of your friend, please save it.'
            : 'A friend’s code was given with your e-mail address. If a friend told you about us, please enter their code.'}
        </p>
      ) : null}
      <label htmlFor="friend-code">Friend’s code</label>
      <input
        id="friend-code"
        className="claims-input"
        autoComplete="off"
        maxLength={12}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      {error ? <p role="alert">{error}</p> : null}
      <button
        type="submit"
        className="claims-btn claims-btn-secondary"
        disabled={!code || state === 'sending'}
      >
        Save
      </button>
    </form>
  );
}
