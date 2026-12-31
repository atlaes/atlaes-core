'use client';

import { useEffect, useState } from 'react';
import {
  cleanFriendCode,
  getFriendCode,
  setFriendCode,
} from '@/lib/friend-referral';
import { friendCodesOpen } from '@/lib/friend-referral-api';

/**
 * "I have a friend's code": a line that opens a field. Filled in already
 * after a visit through a friend's link. The form next to it sends the code.
 * Nothing at all while "Refer a friend" is switched off.
 */
export function FriendCodeInput({ id }: { id: string }) {
  const [asked, setAsked] = useState(false);
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  useEffect(() => {
    let live = true;
    void friendCodesOpen().then((on) => live && setAsked(on));
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    const code = getFriendCode();
    if (!code) return;
    setValue(code);
    setOpen(true);
  }, []);
  if (!asked) return null;
  if (!open)
    return (
      <button
        type="button"
        className="elig-text-link"
        onClick={() => setOpen(true)}
      >
        I have a friend’s code
      </button>
    );
  return (
    <div>
      <label htmlFor={id} className="eligibility-label">
        Friend’s code (optional)
      </label>
      <input
        id={id}
        className="eligibility-input"
        autoComplete="off"
        maxLength={12}
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setFriendCode(e.target.value);
        }}
      />
      {value.trim() && !cleanFriendCode(value) ? (
        <p className="eligibility-helper-text">
          A code has 8 letters and digits.
        </p>
      ) : null}
    </div>
  );
}
