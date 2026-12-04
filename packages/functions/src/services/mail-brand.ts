/**
 * Which brand a mail carries: Germany Pension Refund (GPR, DRV refunds) or
 * CompanyPension (VBL refunds, bAV cash-outs).
 *
 * - A mail about a claim follows the claim's case type.
 * - A mail with no claim (law-firm invite, payout-account notice) uses the
 *   stage default.
 * - Production is GPR only (resources/services sets MAIL_BRAND=gpr), so
 *   there every mail is GPR. Staging runs both brands.
 */
import { env } from '../utils/env';
import { resolveCaseType } from '../drizzle/schema/claims';
import { GPR_BRAND } from './gpr-payout/email-templates/layout';

export type MailBrand = 'companypension' | 'gpr';

export interface MailBrandInfo {
  /** Display name, also the sender name. */
  name: string;
  /** Customer support address named in the mails. */
  supportEmail: string;
}

export const MAIL_BRANDS: Record<MailBrand, MailBrandInfo> = {
  companypension: {
    name: 'CompanyPension',
    supportEmail: 'support@companypension.de',
  },
  gpr: {
    name: GPR_BRAND,
    supportEmail: 'refund@germanypensionrefund.com',
  },
};

/** Brand of a mail with no claim behind it. */
export function defaultMailBrand(
  override: MailBrand | undefined = env.MAIL_BRAND
): MailBrand {
  return override ?? 'companypension';
}

/** Brand of a mail about a claim: DRV refunds are GPR. */
export function mailBrandForClaim(
  claim: {
    caseType?: string | null;
    pensionType?: string | null;
    applicationId?: string | null;
  },
  override: MailBrand | undefined = env.MAIL_BRAND
): MailBrand {
  if (override) return override;
  return resolveCaseType(claim) === 'drv_refund' ? 'gpr' : 'companypension';
}
