import { describe, expect, it } from 'vitest';
import { refundDocumentsSettingSchema } from '../ops-settings';
import { escalationOwner, isNamed } from './escalation';

describe('who takes an escalated task over', () => {
  const both = { first: 'a', second: 'b' };
  it.each([
    ['somebody else had it', 'x', both, 'a'],
    ['nobody had it', null, both, 'a'],
    ['the first person had it', 'a', both, 'b'],
    ['the second person had it', 'b', both, 'a'],
    [
      'only the first is chosen and has it',
      'a',
      { first: 'a', second: null },
      null,
    ],
    ['only the second is chosen', 'x', { first: null, second: 'b' }, null],
    ['nobody is chosen', 'x', { first: null, second: null }, null],
  ] as const)('%s', (_name, owner, people, next) => {
    expect(escalationOwner(owner, people)).toBe(next);
  });

  it('knows the person by the owner written on the list', () => {
    const p = { id: 'a', name: 'Lena Muster', email: 'lena@example.com' };
    for (const w of ['Lena', 'lena muster ', 'Lena@example.com'])
      expect(isNamed(w, p)).toBe(true);
    for (const w of [null, '', 'Len', 'Muster'])
      expect(isNamed(w, p)).toBe(false);
    expect(isNamed('', { ...p, name: null })).toBe(false);
  });

  it('settings saved before keep working; the same person twice is refused', () => {
    expect(refundDocumentsSettingSchema.parse({}).escalateTo).toEqual({
      first: null,
      second: null,
    });
    const id = '7b0c2f0e-93b1-4c8e-8f5d-0d0c2a6f3a11';
    expect(
      refundDocumentsSettingSchema.safeParse({
        escalateTo: { first: id, second: id },
      }).success
    ).toBe(false);
  });
});
