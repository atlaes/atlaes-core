/**
 * The six tabs of the claim page and which section is on which tab. Tested
 * in packages/functions/src/utils/claim-tabs.test.ts (this app has no test
 * runner), so import types only.
 */

export const CLAIM_TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'client', label: 'Client details' },
  { key: 'documents', label: 'Documents & application' },
  { key: 'communication', label: 'Communication' },
  { key: 'payout', label: 'Refund & payout' },
  { key: 'history', label: 'History' },
] as const;

export type ClaimTab = (typeof CLAIM_TABS)[number]['key'];

/**
 * Sections other pages link to with #…. A new block that is the target of a
 * link gets its id here, otherwise the link opens the Overview.
 */
const SECTION_TABS: Record<string, ClaimTab> = {
  tasks: 'overview',
  'internal-reviews': 'overview',
  review: 'documents',
  'bav-recipient-editor': 'documents',
  'claim-documents': 'documents',
  'client-emails': 'communication',
  payout: 'payout',
};

const RELEASE = 'release-';

/** The id of one payout on the claim page. */
export const releaseAnchor = (releaseId: string) => `${RELEASE}${releaseId}`;

/** The payout the address names, or null. */
export const releaseOfHash = (hash: string): string | null =>
  hash.startsWith(RELEASE) ? hash.slice(RELEASE.length) || null : null;

/** Opens exactly this payout on its claim. */
export const payoutHref = (claimId: string, releaseId: string) =>
  `/claims/${claimId}?tab=payout#${releaseAnchor(releaseId)}`;

/**
 * The tab of an address: a section (#…, given without the #) decides before
 * ?tab=. Overview when neither is known.
 */
export function claimTabOf(hash: string, tab: string | null): ClaimTab {
  if (releaseOfHash(hash)) return 'payout';
  if (Object.prototype.hasOwnProperty.call(SECTION_TABS, hash))
    return SECTION_TABS[hash];
  return CLAIM_TABS.find((t) => t.key === tab)?.key ?? 'overview';
}

/**
 * The address after a tab was selected. Everything else in it stays: the
 * bar with "Save and next" reads its task from there.
 */
export function claimTabQuery(current: string, tab: ClaimTab): string {
  const next = new URLSearchParams(current);
  next.set('tab', tab);
  return next.toString();
}
