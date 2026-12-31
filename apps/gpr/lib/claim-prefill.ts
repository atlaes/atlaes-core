import { useQuery } from '@tanstack/react-query';
import apiClient from '@/lib/api';
import type { Claim } from '@/lib/claims-api';

/**
 * Suggestions from the eligibility check the client signed up with (backend
 * services/claim-prefill.ts). They fill fields that are still empty and are
 * saved only when the client continues.
 */
export interface ClaimPrefill {
  nationality?: string;
  currentCountry?: string;
  germanContributionMonths?: number;
}

type PrefillClaim = Pick<Claim, 'id' | 'status' | 'claimType'>;

/** Only for a draft refund of the client's own contributions. */
export const wantsPrefill = (claim: PrefillClaim | undefined): boolean =>
  claim?.status === 'draft' && claim.claimType === 'own_refund';

/**
 * `form` with `suggestion` in `field`, unless the claim has a value there or
 * the client has edited the field (also when they emptied it, or when a
 * reloaded claim emptied it). The same object when nothing changes.
 */
export function suggest<T extends object, K extends keyof T>(
  form: T,
  field: K,
  suggestion: T[K] | undefined,
  edited: boolean
): T {
  return suggestion && !edited && !form[field]
    ? { ...form, [field]: suggestion }
    : form;
}

/** Undefined while loading, when nothing is known, or on an error. */
export function useClaimPrefill(
  claim: PrefillClaim | undefined
): ClaimPrefill | undefined {
  const { data } = useQuery({
    queryKey: ['claim-prefill', claim?.id],
    queryFn: async (): Promise<ClaimPrefill> => {
      const res = await apiClient.get(`/claims/${claim!.id}/prefill`);
      return res.data.prefill;
    },
    enabled: wantsPrefill(claim),
    staleTime: Infinity,
    // The form works without it.
    retry: false,
  });
  return wantsPrefill(claim) ? data : undefined;
}
