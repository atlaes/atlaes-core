/** Removing test claims and accounts by hand (task 179). Pure. */

/** Typed by a manager; the server compares it. */
export const TEST_DATA_PHRASE = 'DELETE TEST DATA';
export const TEST_DATA_MAX = 20;

/** Any row in one of these means that money moved or was planned. */
export const MONEY_TABLES = [
  'claims.funds_receipts',
  'claims.payout_releases',
  'claims.payout_lines',
  'claims.payout_returns',
  'claims.payout_transfer_reports',
  'claims.payout_confirmations',
  'claims.payout_summaries',
  'claims.payout_instructions',
  'claims.refund_confirmations',
];

/** Why nothing of the selection is deleted. */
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

/** Not in the way, but good to know. */
export const TEST_DATA_WARNINGS: Record<string, string> = {
  firm_downloaded:
    'The law firm downloaded the documents. Its copies are not deleted.',
  signed: 'The client signed: make sure this is not a real client.',
  invoices:
    'An invoice stays in Lexware. Cancel it there if it should not count.',
};
