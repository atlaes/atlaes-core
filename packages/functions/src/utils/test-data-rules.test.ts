import { describe, expect, it } from 'vitest';
import * as screen from '../../../../apps/admin/lib/test-data-rules';
import {
  TEST_DATA_BLOCKERS,
  TEST_DATA_PHRASE,
  TEST_DATA_WARNINGS,
  isTestAddress,
} from './test-data-rules';

it('only addresses that nobody can own are test addresses', () => {
  for (const ok of ['a@e2e.test', 'A@Example.com', 'a@mail.example.org'])
    expect(isTestAddress(ok)).toBe(true);
  for (const no of [
    'a@atlaes.de',
    'a@gmail.com',
    'test@test.de',
    'a@example.com.evil.de',
    'a@notexample.com',
    'a@test',
    '',
    null,
  ])
    expect(isTestAddress(no)).toBe(false);
});

describe('the screen for test data', () => {
  it('uses the words of the server', () => {
    expect(screen.TEST_DATA_BLOCKERS).toEqual(TEST_DATA_BLOCKERS);
    expect(screen.TEST_DATA_WARNINGS).toEqual(TEST_DATA_WARNINGS);
    expect(screen.TEST_DATA_PHRASE).toBe(TEST_DATA_PHRASE);
  });

  it('the button needs the switch, a reason and the typed words', () => {
    const free = { blockers: [] };
    const block = screen.removalBlock;
    expect(block(true, { blockers: ['payout'] }, TEST_DATA_PHRASE, 'x')).toBe(
      'This selection cannot be deleted.'
    );
    expect(block(false, free, TEST_DATA_PHRASE, 'x')).toMatch('turned off');
    expect(block(true, free, TEST_DATA_PHRASE, ' ')).toMatch('Say who');
    expect(block(true, free, 'delete', 'x')).toMatch('Type');
    expect(block(true, free, TEST_DATA_PHRASE, 'x')).toBeNull();
  });

  it('names what was removed', () => {
    expect(
      screen.subjectText({ type: 'claim', id: 'c1', address: 'a@e2e.test' })
    ).toBe('Claim c1 (a@e2e.test)');
  });

  it('selects one by one', () => {
    expect(screen.toggled(['a'], 'b')).toEqual(['a', 'b']);
    expect(screen.toggled(['a', 'b'], 'a')).toEqual(['b']);
    expect(screen.isEmpty({ claimIds: [], userIds: [] })).toBe(true);
    expect(screen.tableName('claims.claim_documents')).toBe('claim documents');
  });
});
