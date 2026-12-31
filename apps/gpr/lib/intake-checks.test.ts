/** Warnings and the pension question in the application. */
import { describe, expect, it } from 'vitest';
import {
  asksLocalPensionFor,
  knownLocalPension,
  stepWarnings,
  unseenWarnings,
  withoutChanged,
  type IntakeView,
  type IntakeWarning,
} from './intake-checks';
import { namedRefusal } from './upload-check';

const warning = (over: Partial<IntakeWarning> = {}): IntakeWarning => ({
  key: 'expired_passport',
  step: 'passportUpload',
  mode: 'warn',
  title: 'This passport has expired',
  text: 'The expiry date is 2020-01-01.',
  ...over,
});
const view = (over: Partial<IntakeView> = {}): IntakeView => ({
  applies: true,
  warnings: [warning()],
  localPension: {
    countries: ['TR', 'RS'],
    country: 'TR',
    answer: 'no',
    fromCheck: true,
  },
  ...over,
});

describe('a warning', () => {
  it('stops the first "continue" and not the second', () => {
    const first = unseenWarnings(view(), 'passportUpload', []);
    expect(first).toHaveLength(1);
    expect(unseenWarnings(view(), 'passportUpload', first)).toEqual([]);
  });
  it('comes back when it says something else', () => {
    const other = view({ warnings: [warning({ text: '2021-01-01' })] });
    expect(unseenWarnings(other, 'passportUpload', [warning()])).toHaveLength(
      1
    );
  });
  it('is only for its step; a refusal comes from the server', () => {
    expect(unseenWarnings(view(), 'currentAddress', [])).toEqual([]);
    const refused = view({ warnings: [warning({ mode: 'refuse' })] });
    expect(unseenWarnings(refused, 'passportUpload', [])).toEqual([]);
    expect(unseenWarnings(null, 'passportUpload', [])).toEqual([]);
  });
});

describe('a field the client changes', () => {
  const poBox = warning({ key: 'po_box', step: 'currentAddress' });
  const abroad = warning({ key: 'paying_abroad', step: 'currentAddress' });
  const national = warning({ key: 'national_id' });

  it('hides the warning about it, and no other', () => {
    expect(withoutChanged([warning()], ['passportExpiryDate'])).toEqual([]);
    expect(
      withoutChanged([warning(), national], ['passportExpiryDate'])
    ).toEqual([national]);
    expect(withoutChanged([warning(), national], ['passportFile'])).toEqual([]);
    expect(withoutChanged([poBox, abroad], ['addressLine2'])).toEqual([abroad]);
    expect(withoutChanged([poBox, abroad], ['country'])).toEqual([poBox]);
    expect(withoutChanged([poBox, abroad], ['localPension'])).toEqual([poBox]);
    const same = [poBox];
    expect(withoutChanged(same, ['city'])).toBe(same);
  });
  it('shows it again at the next "continue" when it still applies', () => {
    const now = view({ warnings: [poBox] });
    const left = withoutChanged([poBox], ['addressLine1']);
    expect(unseenWarnings(now, 'currentAddress', left)).toEqual([poBox]);
  });
  it('a new warning does not push out one that still applies', () => {
    const now = view({ warnings: [poBox, abroad, warning()] });
    expect(unseenWarnings(now, 'currentAddress', [poBox])).toEqual([abroad]);
    const shown = stepWarnings(now, 'currentAddress');
    expect(shown).toEqual([poBox, abroad]);
    expect(unseenWarnings(now, 'currentAddress', shown)).toEqual([]);
  });
});

describe('the state pension question', () => {
  it('is asked for the listed countries on claims with the checks', () => {
    expect(asksLocalPensionFor(view(), 'TR')).toBe(true);
    expect(asksLocalPensionFor(view(), 'PH')).toBe(false);
    expect(asksLocalPensionFor(view({ localPension: null }), 'TR')).toBe(false);
    expect(asksLocalPensionFor(undefined, 'TR')).toBe(false);
  });
  it('takes an answer over only for the same country', () => {
    expect(knownLocalPension(view(), 'TR')).toBe('no');
    expect(knownLocalPension(view(), 'RS')).toBeNull();
  });
});

it('shows what a refused file is when the server names it', () => {
  const error = (data: unknown) => ({ response: { data } });
  expect(
    namedRefusal(error({ error: 'An Anmeldung', detail: 'registration' }))
  ).toBe('An Anmeldung');
  expect(namedRefusal(error({ error: 'Something else' }))).toBeNull();
  expect(namedRefusal(new Error('network'))).toBeNull();
});
