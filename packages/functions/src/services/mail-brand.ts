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
  /** Sign-off of automated mails. */
  team: string;
  /** Customer support address named in the mails. */
  supportEmail: string;
}

export const MAIL_BRANDS: Record<MailBrand, MailBrandInfo> = {
  companypension: {
    name: 'CompanyPension',
    team: 'Your CompanyPension team',
    supportEmail: 'support@companypension.de',
  },
  gpr: {
    name: GPR_BRAND,
    // Johannes, 24 Dec 2026: one team identity in every automated mail.
    // The mails sent take the name from Settings ("payout_signer").
    team: `${GPR_BRAND} Team`,
    supportEmail: 'refund@germanypensionrefund.com',
  },
};

/**
 * Reply-To of a mail to a client.
 *
 * - GPR: always refund@germanypensionrefund.com. An address stored on the
 *   claim is ignored, so staff addresses stay private and drafts written
 *   before this rule follow it too (handover v1.2, 04-19 and 08-12).
 * - CompanyPension: the case owner set on the claim, else the mailbox.
 *
 * Never the internal OPS_NOTIFICATION_EMAIL list: that is for notices to
 * the team (Johannes, 18 Dec 2026).
 */
export function clientReplyTo(
  ownerEmail: string | null | undefined,
  brand: MailBrand
): string {
  if (brand === 'gpr') return MAIL_BRANDS.gpr.supportEmail;
  const owner = ownerEmail
    ?.split(/[,;]/)
    .map((s) => s.trim())
    .find(Boolean);
  return owner || MAIL_BRANDS[brand].supportEmail;
}

/**
 * Reply-To of an automated client mail that had none: GPR gets the refund
 * mailbox, the other brands stay as they are.
 */
export function gprReplyTo(brand: MailBrand | undefined): string | undefined {
  return brand === 'gpr' ? MAIL_BRANDS.gpr.supportEmail : undefined;
}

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
