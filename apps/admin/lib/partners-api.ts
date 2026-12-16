import apiClient from './api';

/**
 * Partner attribution (backend routes/partners-admin.ts,
 * services/partner-attribution.ts).
 */
export interface PartnerDef {
  id: string;
  label: string;
  terms: 'paid' | 'track' | 'manual';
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
