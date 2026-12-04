/**
 * Contract withdrawal (Widerruf): `POST /api/withdrawals/identify` and
 * `/confirm`. Signed in, the owner path needs no name/e-mail re-check; the
 * auth token is attached by `apiClient`.
 */
import { apiClient } from './api';
import type { Claim } from './claims-api';

export interface WithdrawalContract {
  claimId: string;
  fullName: string;
  email: string;
  pensionTypeOrInstitution: string;
  contractDate: string | null;
  paymentDate: string | null;
  applicationAlreadySubmitted: boolean;
  /** Exact wording stored with the withdrawal. */
  declarationText: string;
  alreadyWithdrawn: boolean;
}

export async function identifyWithdrawal(input: {
  fullName: string;
  email: string;
  claimId: string;
  pensionTypeOrInstitution: string;
}): Promise<WithdrawalContract> {
  const { data } = await apiClient.post('/withdrawals/identify', input);
  return data.contract;
}

/**
 * The withdrawal is only made by this call. Name and e-mail go along so a
 * session that lapsed since `identify` still matches on the public path.
 */
export async function confirmWithdrawal(input: {
  claimId: string;
  pensionTypeOrInstitution: string;
  fullName?: string;
  email?: string;
}): Promise<WithdrawalContract> {
  const { data } = await apiClient.post('/withdrawals/confirm', input);
  return data.contract;
}

/**
 * The account's GPR contract: the newest DRV refund claim. Claims without
 * a case type are GPR claims from before case types existed.
 */
export function pickWithdrawalClaim(
  claims: Pick<Claim, 'id' | 'caseType' | 'createdAt'>[]
): string | null {
  const gpr = claims
    .filter((c) => !c.caseType || c.caseType === 'drv_refund')
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return gpr[0]?.id ?? null;
}

/** "12 Mar 2026", or "—". */
export function formatContractDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Europe/Berlin',
  });
}

/** The declaration as paragraphs (the backend joins them with a blank line). */
export function declarationParagraphs(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/** The API's `{ error }` message, if the response carries one. */
export function apiErrorMessage(err: unknown): string {
  const data = (err as { response?: { data?: { error?: unknown } } })?.response
    ?.data;
  return typeof data?.error === 'string' ? data.error : '';
}
