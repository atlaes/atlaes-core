import { describe, expect, it } from 'vitest';
import { taskButton } from '@/components/account/HomePanel';
import type { AccountOpenTask } from './account-api';
import { readyToSign, signHref } from './account-signing';

const documents = [
  { id: 'a', label: 'A1310', url: 'https://files.example/a' },
  { id: 'b', label: 'Power of attorney', url: 'https://files.example/b' },
];

describe('signing again', () => {
  it('needs a tick for every document shown', () => {
    const open = { state: 'open' as const, documents };
    expect(readyToSign(open, [])).toBe(false);
    expect(readyToSign(open, ['a'])).toBe(false);
    expect(readyToSign(open, ['a', 'b'])).toBe(true);
    expect(readyToSign({ ...open, documents: [] }, [])).toBe(false);
  });

  it('not when it was replaced, or cannot be read', () => {
    const all = ['a', 'b'];
    expect(readyToSign({ state: 'outdated', documents }, all)).toBe(false);
    expect(readyToSign({ state: 'signed', documents }, all)).toBe(false);
    expect(
      readyToSign(
        { state: 'open', documents: [{ ...documents[0], url: null }] },
        all
      )
    ).toBe(false);
  });

  it('the account leads there, not to an upload', () => {
    expect(
      taskButton({ id: 'r 1', button: 'sign' } as AccountOpenTask)?.href
    ).toBe(signHref('r 1'));
    expect(signHref('r 1')).toBe('/account/sign/r%201');
  });
});
