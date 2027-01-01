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
 * Sections other pages link to with #…. A section that is not here is still
 * found once it is on the page (tabOfElement); listed, its tab opens at
 * once, before the section has its data.
 */
const SECTION_TABS: Record<string, ClaimTab> = {
  tasks: 'overview',
  dates: 'overview',
  'internal-reviews': 'overview',
  privacy: 'client',
  identity: 'client',
  eligibility: 'documents',
  order: 'documents',
  review: 'documents',
  'client-requests': 'documents',
  forwarded: 'documents',
  'pack-versions': 'documents',
  'sign-again': 'documents',
  kontenklaerung: 'documents',
  'child-raising': 'documents',
  'correction-hold': 'documents',
  'bav-recipient-editor': 'documents',
  'claim-documents': 'documents',
  rejection: 'communication',
  complaints: 'communication',
  'client-files': 'communication',
  'other-refunds': 'communication',
  'client-emails': 'communication',
  payout: 'payout',
  'deregistration-surcharge': 'payout',
};

const RELEASE = 'release-';
const PAYOUT = 'payout-';

/** The same for ids that end in the id of a record: "payout-<releaseId>". */
const PREFIX_TABS: [prefix: string, tab: ClaimTab][] = [
  [RELEASE, 'payout'],
  [PAYOUT, 'payout'],
];

/** The id of one payout on the claim page. */
export const releaseAnchor = (releaseId: string) => `${RELEASE}${releaseId}`;

/** The payout the address names, or null. */
export const releaseOfHash = (hash: string): string | null => {
  const prefix = [RELEASE, PAYOUT].find((p) => hash.startsWith(p));
  return (prefix && hash.slice(prefix.length)) || null;
};

const PANEL = 'claim-panel-';

/** The id of the element that holds the sections of a tab. */
export const panelId = (tab: ClaimTab) => `${PANEL}${tab}`;

/** The tab an element of the page is on; null outside the tabs. */
export function tabOfElement(
  element: Pick<Element, 'closest'> | null
): ClaimTab | null {
  const id = element?.closest(`[id^="${PANEL}"]`)?.id;
  return CLAIM_TABS.find((t) => panelId(t.key) === id)?.key ?? null;
}

/**
 * The tab of an address: a section (#…, given without the #) decides before
 * ?tab=. `found` is where the section really is (tabOfElement), null while
 * it is not on the page. Overview when nothing is known.
 */
export function claimTabOf(
  hash: string,
  tab: string | null,
  found: ClaimTab | null = null
): ClaimTab {
  if (found) return found;
  if (Object.prototype.hasOwnProperty.call(SECTION_TABS, hash))
    return SECTION_TABS[hash];
  const prefix = PREFIX_TABS.find(
    ([p]) => hash.startsWith(p) && hash.length > p.length
  );
  if (prefix) return prefix[1];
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
