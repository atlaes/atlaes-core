import apiClient from './api';

/**
 * Partner attribution (backend routes/partners-admin.ts,
 * services/partner-attribution.ts).
 */
export interface PartnerDef {
  id: string;
  label: string;
  /** Managers only. */
  terms?: 'paid' | 'track' | 'manual';
}

export interface AttributionTouch {
  at?: string;
  entryPath?: string;
  landingPage?: string;
  referrer?: string;
  partner?: string;
  placement?: string;
  via?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  gclid?: string;
  gbraid?: string;
  wbraid?: string;
  msclkid?: string;
  fbclid?: string;
}

export interface AttributionResolution {
  partner: string | null;
  placement: string | null;
  matchedBy: string | null;
  touchIndex: number | null;
  review: string[];
  excluded: string | null;
  rulesVersion: string;
}

export interface StaffRecord {
  partner: string | null;
  placement: string | null;
  reason: string;
  evidence: string | null;
  introducedOn: string | null;
  actorId: string;
  at: string;
  previous: { partner: string | null; placement: string | null };
  /** The claims changed; absent on older records: all of them. */
  claimIds?: string[];
}

export interface ClaimAttribution {
  claimId: string;
  userId: string;
  partner: string | null;
  placement: string | null;
  claimAttribution:
    | ({
        touches?: AttributionTouch[];
        resolution?: AttributionResolution;
      } & AttributionTouch)
    | null;
  accountAttribution: {
    touches?: AttributionTouch[];
    resolution?: AttributionResolution;
    staff?: StaffRecord[];
  } | null;
  conflicts: PartnerConflictView[];
  friend: FriendOnClaim | null;
  introduction: IntroductionFacts & {
    signals: Array<IntroductionFacts & { key: string; result: string }>;
    changes: Array<{
      previous: IntroductionFacts;
      next: IntroductionFacts;
      reason: string;
      evidence: string | null;
      at: string;
    }>;
  };
  milestones: Array<{
    milestone: string;
    reachedOn: string;
    grossEur: string | null;
    now: { reachedOn: string; grossEur: string | null } | null;
  }>;
}

/** The one introduction of a refund (backend refund-introductions.ts). */
export interface IntroductionFacts {
  partner: string | null;
  placement: string | null;
  introducedAt: string | null;
  origin: 'visit' | 'introduction' | 'import' | 'staff';
  matchedBy: string | null;
  reference: string | null;
}

export interface PartnerConflictView {
  reasons: string[];
  openedAt: string;
  resolvedAt: string | null;
  /** Managers only. */
  resolution: string | null;
  /** Who counts, when a friend's referral was on record too. */
  counts: 'partner' | 'friend' | null;
}

/** A friend's referral of this client (backend friend-referrals/on-record). */
export interface FriendOnClaim {
  state: 'running' | 'no_reward' | 'undecided' | 'approved' | 'declined';
  /** The refund cannot count for a partner. */
  blocksPartner: boolean;
  settledOn: string | null;
}

export interface StaffAttributionInput {
  partner: string | null;
  placement: string | null;
  reason: string;
  evidence: string | null;
  introducedOn: string | null;
}

export async function getPartnerRegister(): Promise<PartnerDef[]> {
  const { data } = await apiClient.get('/admin/partners/register');
  return data.partners;
}

export async function getClaimAttribution(
  claimId: string
): Promise<ClaimAttribution> {
  const { data } = await apiClient.get(
    `/admin/partners/claims/${claimId}/attribution`
  );
  return data.attribution;
}

export async function setClaimAttribution(
  claimId: string,
  input: StaffAttributionInput
): Promise<ClaimAttribution> {
  const { data } = await apiClient.put(
    `/admin/partners/claims/${claimId}/attribution`,
    input
  );
  return data.attribution;
}

// ------------------------------------------------- introductions (0045)

export type IntroductionChannel = 'email' | 'partner_case' | 'manual';
export type ApplyOutcome =
  | 'applied'
  | 'no_account'
  | 'already_credited'
  | 'replaced'
  | 'after_order'
  | 'conflict';

export interface Introduction {
  id: string;
  email: string;
  partner: string | null;
  placement: string | null;
  channel: string;
  source: 'staff' | 'legacy_import';
  introducedAt: string;
  reference: string | null;
  evidence: string | null;
  review: string[];
  accountId: string | null;
  accountPartner: string | null;
}

export interface IntroductionInput {
  email: string;
  partner: string;
  placement: string | null;
  channel: IntroductionChannel;
  introducedOn: string;
  reference: string | null;
  evidence: string | null;
}

export interface RecordedIntroduction {
  id: string;
  reference: string | null;
  outcome: ApplyOutcome;
  currentPartner?: string;
}

export type LegacySheet = 'leads' | 'v0900' | 'wegzug';

export interface LegacyImportResult {
  sheet: LegacySheet;
  dryRun: boolean;
  total: number;
  credited: number;
  alreadyImported: number;
  imported: number;
  byPartner: Record<string, number>;
  accounts: Record<ApplyOutcome, number>;
  /** Claims whose partner changes, or that a manager has to decide on. */
  claims: Array<{
    row: number;
    email: string;
    claimId: string;
    from: string | null;
    to: string | null;
    result: string;
  }>;
  skipped: Array<{ row: number; reason: string }>;
  /** Kept rows (first 200) to check before importing. */
  rows: LegacyPreviewRow[];
}

export interface LegacyPreviewRow {
  row: number;
  email: string;
  introducedAt: string;
  partner: string | null;
  placement: string | null;
  review: string[];
  alreadyImported: boolean;
}

export async function getIntroductions(filter: {
  email?: string;
  partner?: string;
}): Promise<Introduction[]> {
  const { data } = await apiClient.get('/admin/partners/introductions', {
    params: {
      email: filter.email || undefined,
      partner: filter.partner || undefined,
    },
  });
  return data.introductions;
}

export async function recordIntroduction(
  input: IntroductionInput
): Promise<RecordedIntroduction> {
  const { data } = await apiClient.post('/admin/partners/introductions', input);
  return data.introduction;
}

export async function importLegacySheet(input: {
  sheet: LegacySheet;
  csv: string;
  dryRun: boolean;
  dateOrder?: 'dmy' | 'mdy';
}): Promise<LegacyImportResult> {
  const { data } = await apiClient.post(
    '/admin/partners/introductions/import',
    input
  );
  return data.result;
}
