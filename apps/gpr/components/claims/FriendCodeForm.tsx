'use client';

import { useEffect, useState } from 'react';
import {
  cleanFriendCode,
  forgetFriendCode,
  getFriendCode,
} from '@/lib/friend-referral';
import { sendFriendCode } from '@/lib/friend-referral-api';
import { readStaffView } from '@/lib/staff-view';

/** For a client who has not ordered yet and was referred by a friend. */
export function FriendCodeForm() {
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

  // A code from the friend's link, for somebody who signed in without the
  // eligibility form.
  useEffect(() => {
    const code = getFriendCode();
    if (!code || readStaffView()) return;
    setValue(code);
    setOpen(true);
    void send(code);
  }, []);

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
