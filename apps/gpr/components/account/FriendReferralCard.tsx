'use client';

import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { friendLink } from '@/lib/friend-referral';
import {
  chooseFriendAccount,
  getFriendReferral,
  openFriendReferral,
  type FriendAccount,
} from '@/lib/friend-referral-api';
import { readStaffView } from '@/lib/staff-view';
import { formatLongDate } from './format';
import { Button, Card, Column } from './primitives';

const eur = (n: number) => `€${n.toLocaleString('en-US')}`;

const T = {
  title: 'Refer a friend',
  text: (reward: number, min: number) =>
    `Do you know somebody who worked in Germany? Send them your personal link. If they become a new client through it and their refund is ${eur(min)} or more, you receive ${eur(reward)} once their refund is complete.`,
  code: (code: string) => `Or give them your code: ${code}`,
  private: 'We do not tell you how far their application is.',
  copy: 'Copy the link',
  copied: 'Copied',
  owed: (amount: number, day: string) =>
    `Your reward of ${eur(amount)} was approved on ${formatLongDate(day)}.`,
  settled: (amount: number, day: string) =>
    `Your reward of ${eur(amount)} was paid on ${formatLongDate(day)}.`,
  account: 'Account for your reward',
  missing: 'Please choose the account for your reward.',
  changed: 'The account you chose has changed. Please choose again.',
  other: 'You chose another account. We will ask you for the details.',
  another: 'Another account',
  save: 'Save',
  failed: 'That did not work. Please try again.',
};

const accountText = (a: FriendAccount) =>
  [a.holder, a.bank, `${a.accountLabel} ending in ${a.accountEnding}`]
    .filter(Boolean)
    .join(', ');
const keyOf = (a: FriendAccount) => `${a.releaseId}:${a.version}`;
const QUERY = ['account-friend-referral'];

/** Renders nothing until the client's own refund is complete. */
export function FriendReferralCard() {
  const client = useQueryClient();
  const { data } = useQuery({
    queryKey: QUERY,
    queryFn: getFriendReferral,
    retry: false,
  });
  const [copied, setCopied] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  // The first time the client sees the card it gets its code.
  const needsCode = !!data?.offered && !data.code;
  useEffect(() => {
    if (!needsCode || readStaffView()) return;
    openFriendReferral()
      .then((card) => client.setQueryData(QUERY, card))
      .catch(() => undefined);
  }, [needsCode, client]);

  if (!data) return null;
  const link = data.code ? friendLink(window.location.origin, data.code) : null;
  const { state, chosen } = data.account;
  const value =
    picked ?? (chosen ? keyOf(chosen) : state === 'other' ? 'other' : '');

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      /* the link is on the page to copy by hand */
    }
  };
  const save = async () => {
    const account = data.accounts.find((a) => keyOf(a) === value);
    if (!account && value !== 'other') return;
    setBusy(true);
    setFailed(false);
    try {
      const card = await chooseFriendAccount(
        account
          ? { releaseId: account.releaseId, version: account.version }
          : { other: true }
      );
      client.setQueryData(QUERY, card);
      setPicked(null);
    } catch {
      setFailed(true);
      void client.invalidateQueries({ queryKey: QUERY });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Column>
      <Card title={T.title}>
        {data.offered ? (
          <>
            <p>{T.text(data.rewardEur, data.minRefundEur)}</p>
            {link && data.code ? (
              <>
                <p style={{ overflowWrap: 'anywhere' }}>{link}</p>
                <p>{T.code(data.code)}</p>
                <div className="acc-actions">
                  <Button size="sm" onClick={() => void copy()}>
                    {copied ? T.copied : T.copy}
                  </Button>
                </div>
              </>
            ) : null}
            <p className="acc-card-muted">{T.private}</p>
          </>
        ) : null}

        {data.rewards.map((r, i) => (
          <p key={i}>
            {r.settledOn
              ? T.settled(r.amountEur, r.settledOn)
              : T.owed(r.amountEur, r.approvedOn)}
          </p>
        ))}

        {data.rewards.some((r) => !r.settledOn) ? (
          <div className="acc-field" role="radiogroup" aria-label={T.account}>
            <span className="acc-label">{T.account}</span>
            {state === 'missing' ? <p>{T.missing}</p> : null}
            {state === 'changed' ? <p>{T.changed}</p> : null}
            {state === 'other' ? <p>{T.other}</p> : null}
            {[
              ...data.accounts.map((a) => ({
                key: keyOf(a),
                label: accountText(a),
              })),
              { key: 'other', label: T.another },
            ].map((o) => (
              <label key={o.key}>
                <input
                  type="radio"
                  name="friend-reward-account"
                  checked={value === o.key}
                  onChange={() => setPicked(o.key)}
                />{' '}
                {o.label}
              </label>
            ))}
            <div className="acc-actions">
              <Button
                size="sm"
                variant="secondary"
                disabled={busy || !picked}
                onClick={() => void save()}
              >
                {T.save}
              </Button>
            </div>
            {failed ? <p role="alert">{T.failed}</p> : null}
          </div>
        ) : null}
      </Card>
    </Column>
  );
}
