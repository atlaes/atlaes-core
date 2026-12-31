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
  'claims.payout_release_holds',
  'claims.mandate_terms',
  'claims.payout_customers',
  'claims.small_refund_settlements',
  'claims.refund_confirmations',
  'claims.summitfx_setups',
  'claims.summitfx_bookings',
  'claims.summitfx_dispatches',
  'claims.summitfx_questions',
  'shared.friend_rewards',
];

/**
 * Addresses that nobody can own (RFC 2606): the automatic tests use
 * `@e2e.test`. A real address of a tester does not count, because it cannot
 * be told apart from a client's.
 */
export const isTestAddress = (email: string | null | undefined): boolean =>
  /@([a-z0-9-]+\.)*(example\.(com|org|net)|[a-z0-9-]+\.(test|example|invalid))$/.test(
    email?.trim().toLowerCase() ?? ''
  );

/** Why nothing of the selection is deleted. No confirmation changes that. */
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

/** Not in the way, but good to know. */
export const TEST_DATA_WARNINGS: Record<string, string> = {
  firm_released: 'The law firm can already see the claim in its portal.',
};
