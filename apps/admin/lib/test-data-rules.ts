/**
 * Texts and rules for the tool that removes test data. Pure; tested in
 * packages/functions/src/utils/test-data-rules.test.ts.
 */
import type { Selection, TestDataPreview } from './test-data-api';

export const TEST_DATA_PHRASE = 'DELETE TEST DATA';

export const TEST_DATA_BLOCKERS: Record<string, string> = {
  payout: 'There is a payout or a payment from the pension office',
  bank_line: 'A line of a bank statement is linked to it',
  customer_payment: 'The client paid something',
  invoice_paid: 'An invoice is marked as paid',
  staff: 'It is the account of a staff member or of the law firm',
  other_product: 'It belongs to CompanyPension',
  hold: 'A hold is active',
  privacy_request: 'A privacy request is open',
  other_records: 'A claim or an account you did not select would go with it',
  reference_kept: 'Another record that is kept still refers to it',
};

export const TEST_DATA_WARNINGS: Record<string, string> = {
  firm_downloaded:
    'The law firm downloaded the documents. Its copies are not deleted.',
  signed: 'The client signed: make sure this is not a real client.',
  invoices:
    'An invoice stays in Lexware. Cancel it there if it should not count.',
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
    return 'Live deletion is turned off (Retention). This is only a preview.';
  if (!reason.trim()) return 'Say who agreed that this is test data.';
  if (typed.trim() !== TEST_DATA_PHRASE)
    return `Type ${TEST_DATA_PHRASE} to confirm.`;
  return null;
}

/** `claims.claim_documents` → `claim documents`. */
export const tableName = (t: string) =>
  t.replace(/^[a-z]+\./, '').replace(/_/g, ' ');
export const total = (counts: Record<string, number>) =>
  Object.values(counts).reduce((a, b) => a + b, 0);
