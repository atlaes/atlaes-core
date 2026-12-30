import type { PayoutRouteCode } from './providers';

/** Method names for staff (launch handover ch. 08); no route numbers. */
export const PAYOUT_METHOD_NAMES: Record<PayoutRouteCode, string> = {
  A: 'SEPA in EUR',
  B: 'SummitFX managed conversion',
  C: 'SWIFT in EUR',
};

export const payoutMethodName = (
  route: string | null | undefined
): string | null => PAYOUT_METHOD_NAMES[route as PayoutRouteCode] ?? null;
