/**
 * Texts and rules for the tool that removes test data. Pure; tested in
 * packages/functions/src/utils/test-data-rules.test.ts.
 */
import type { Selection, TestDataLog, TestDataPreview } from './test-data-api';

export const TEST_DATA_PHRASE = 'DELETE TEST DATA';

export const TEST_DATA_BLOCKERS: Record<string, string> = {
  payout: 'There is a payout or a payment from the pension office',
  bank_line: 'A line of a bank statement is linked to it',
  customer_payment: 'The client paid something',
  invoice_paid: 'An invoice is marked as paid',
  invoice_issued: 'An invoice was issued',
  signed: 'The client signed the mandate or another paper',
  firm_downloaded: 'The law firm downloaded the documents',
  posted: 'A posting date is recorded: it went to the pension office',
  not_test_address: 'The e-mail address is not a test address',
  address_unproven:
    'It cannot be shown that the account had a test address from the day it was created, or the address was changed from or to a real one',
  staff: 'It is the account of a staff member or of the law firm',
  other_product: 'It belongs to CompanyPension',
  hold: 'A hold is active',
  privacy_request: 'A privacy request is open',
  other_records: 'A claim or an account you did not select would go with it',
  reference_kept: 'Another record that is kept still refers to it',
};

export const TEST_DATA_WARNINGS: Record<string, string> = {
  firm_released: 'The law firm can already see the claim in its portal.',
};

export function toggled(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
}

export const isEmpty = (s: Selection) =>
  !s.claimIds.length && !s.userIds.length;

/** Why the button is off; null: it can be pressed. */
export function removalBlock(
  live: boolean,
  p: Pick<TestDataPreview, 'blockers'>,
  typed: string,
  reason: string
): string | null {
  if (p.blockers.length) return 'This selection cannot be deleted.';
  if (!live)
    return 'The deletion of test data is turned off. This is only a preview.';
  if (!reason.trim()) return 'Say who agreed that this is test data.';
  if (typed.trim() !== TEST_DATA_PHRASE)
    return `Type ${TEST_DATA_PHRASE} to confirm.`;
  return null;
}

/** `Claim 1a2b3c4d (test address)`, as the log names it. */
export const subjectText = (s: TestDataLog['subjects'][number]) =>
  `${s.type === 'claim' ? 'Claim' : 'Account'} ${s.id} (${s.address})`;

/** `claims.claim_documents` → `claim documents`. */
export const tableName = (t: string) =>
  t.replace(/^[a-z]+\./, '').replace(/_/g, ' ');
export const total = (counts: Record<string, number>) =>
  Object.values(counts).reduce((a, b) => a + b, 0);
