/**
 * The two notices of the payout that are not in the payout plan: "You can
 * continue with your payout" and "Your payout details were updated". Each
 * carries the service the client knows: Germany Pension Refund for DRV
 * refunds, CompanyPension (layout, sender, case manager) for the others.
 */

import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { users } from '../../drizzle/schema/shared';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { payoutEmailLog } from '../../drizzle/schema/payout-emails';
import { payoutReleaseHolds } from '../../drizzle/schema/payout-holds';
import { accountUrl } from '../client-updates';
import { claimCase } from '../client-updates/case-columns';
import { sendClientUpdateEmail } from '../client-updates/emails/send';
import {
  renderPayoutEmailHtml,
  renderPayoutEmailText,
  type PayoutEmailBlock,
} from '../gpr-payout/email-templates/layout';
import { clientReplyTo, gprReplyTo, mailBrandForClaim } from '../mail-brand';
import { OpsSettingsService } from '../ops-settings';
import { endedCauses, withdrawalStops } from '../payout-emails/ended-claim';
import { sendRawPayoutEmail } from '../payout-emails/send';
import { senderIdentity } from '../payout-emails/signers';
import {
  PAYOUT_TEMPLATE_VERSION,
  PRODUCT_FIELDS,
  type PayoutProduct,
} from '../payout-emails/templates';
import { payoutLinkQuery } from '../service-scope';
import { todayBerlin } from './deadlines';
import { decisionHold } from './decision-hold';
import { isContactPaused, isStoppedByAssignment } from './readiness';

type ClaimRow = typeof claimsTable.$inferSelect;
type ReleaseRow = typeof payoutReleases.$inferSelect;

const productOf = (claim: ClaimRow): PayoutProduct =>
  resolveCaseType(claim) === 'drv_refund' ? 'gpr' : 'bav';

/** In the payout e-mail log. */
export const CONTINUE_TEMPLATE = 'CONT';

interface Notice {
  subject: string;
  paragraphs: string[];
  button?: { label: string; url: string };
}

async function send(
  claim: ClaimRow,
  to: string,
  notice: Notice
): Promise<boolean> {
  const hi = `Hi ${claim.firstName || 'there'},`;
  const { subject, button } = notice;
  if (productOf(claim) === 'gpr') {
    const names = await OpsSettingsService.payoutSigner();
    return await sendClientUpdateEmail({
      to,
      subject,
      paragraphs: [
        hi,
        ...notice.paragraphs,
        // The renderer turns this line into the button.
        ...(button ? [`${button.label}: ${button.url}`] : []),
        `Best regards,\n${names.teamName}`,
      ],
      button,
      fromName: names.senderName,
      replyTo: gprReplyTo(mailBrandForClaim(claim)),
    });
  }
  // As every other CompanyPension payout e-mail.
  const [owner] = await db
    .select({
      name: claimCase.communicationOwner,
      email: claimCase.communicationOwnerEmail,
    })
    .from(claimCase)
    .where(eq(claimCase.id, claim.id))
    .limit(1);
  const sender = senderIdentity('bav', owner?.name);
  const blocks: PayoutEmailBlock[] = [hi, ...notice.paragraphs].map((text) => ({
    kind: 'p',
    text,
  }));
  if (button) blocks.push({ kind: 'button', ...button });
  const content = {
    subject,
    preheader: notice.paragraphs[0],
    blocks,
    closing: '',
    signature: '',
    signer: sender.signer,
    brand: PRODUCT_FIELDS.bav.brand,
  };
  return await sendRawPayoutEmail({
    fromName: sender.fromName,
    to,
    bcc: null,
    replyTo: clientReplyTo(owner?.email, mailBrandForClaim(claim)),
    subject,
    html: renderPayoutEmailHtml(content),
    text: renderPayoutEmailText(content),
  });
}

const emailOf = async (claim: ClaimRow): Promise<string | null> => {
  const [u] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, claim.userId))
    .limit(1);
  return u?.email ?? null;
};

/** "Payout details need review": what the client is told about it. */
export async function sendDetailsUpdated(claim: ClaimRow): Promise<void> {
  const to = await emailOf(claim);
  if (!to) return;
  const { brand } = PRODUCT_FIELDS[productOf(claim)];
  const payment =
    productOf(claim) === 'gpr'
      ? 'refund payout'
      : PRODUCT_FIELDS.bav.paymentDescription;
  // Wording provisional (the brief names the notice but gives no text).
  await send(claim, to, {
    subject: 'Your payout details were updated',
    paragraphs: [
      `The bank details for your ${payment} were just confirmed in your ${brand} account. Because they differ from the details we had on file, or the account is held by someone else or in another country, our team will review them before the transfer.`,
      'If you did not make this change, please reply to this e-mail straight away.',
    ],
  });
}

/**
 * The client can really go on: nothing holds this payout. A bank change or
 * a returned payment that staff opened again for a new signature keeps its
 * hold, and the client has to act all the same (bank-change.ts, reopen).
 */
async function onHold(claim: ClaimRow, r: ReleaseRow): Promise<boolean> {
  if (claim.payoutHoldAt || isStoppedByAssignment(r)) return true;
  if ((await endedCauses(claim, r.id)).length) return true;
  if (await withdrawalStops(claim.id, r.id)) return true;
  // A newer decision is to be checked, or matched, first.
  if (await decisionHold(claim, r)) return true;
  if (!r.heldAt) return false;
  const open = await db
    .select({
      kind: payoutReleaseHolds.kind,
      reopenedAt: payoutReleaseHolds.reopenedAt,
    })
    .from(payoutReleaseHolds)
    .where(
      and(
        eq(payoutReleaseHolds.releaseId, r.id),
        isNull(payoutReleaseHolds.liftedAt)
      )
    );
  return !open.some((h) => h.reopenedAt);
}

/**
 * "We'll let you know when you can continue" (spec v1.5, 3a). `event` names
 * what was finished (a review, a check, a new instruction): one e-mail for
 * each, however often staff press the button. Not sent while the payout is
 * on hold or contact is paused; the usual reminders follow afterwards.
 * Never throws.
 */
export async function sendCanContinue(
  claimId: string,
  releaseId: string,
  event: string,
  /** Something else stops it that only the caller can read. */
  stopped: (releaseId: string) => Promise<boolean>
): Promise<void> {
  try {
    // The client could not sign.
    if (await OpsSettingsService.signingPaused()) return;
    const [row] = await db
      .select({ claim: claimsTable, r: payoutReleases })
      .from(payoutReleases)
      .innerJoin(claimsTable, eq(claimsTable.id, payoutReleases.claimId))
      .where(
        and(
          eq(payoutReleases.id, releaseId),
          eq(payoutReleases.claimId, claimId)
        )
      )
      .limit(1);
    if (!row || row.r.status !== 'open') return;
    const { claim, r } = row;
    if (isContactPaused(claim, todayBerlin())) return;
    if ((await onHold(claim, r)) || (await stopped(r.id))) return;
    const to = await emailOf(claim);
    if (!to) return;
    const url = `${accountUrl()}/payout/release${await payoutLinkQuery(claim)}`;
    const [claimed] = await db
      .insert(payoutEmailLog)
      .values({
        claimId,
        releaseId,
        template: CONTINUE_TEMPLATE,
        eventKey: `${CONTINUE_TEMPLATE}:${releaseId}:${event}`,
        templateVersion: PAYOUT_TEMPLATE_VERSION,
        recipient: to,
      })
      .onConflictDoNothing({ target: payoutEmailLog.eventKey })
      .returning({ id: payoutEmailLog.id });
    if (!claimed) return;
    // The spec promises this message but gives no text for it.
    const sent = await send(claim, to, {
      subject: 'You can continue with your payout',
      paragraphs: [
        `We have finished our check. You can now continue with your payout in your ${PRODUCT_FIELDS[productOf(claim)].brand} account.`,
      ],
      button: { label: 'Continue with your payout', url },
    });
    // Nothing tries this one again. Not sent, it stays "sending", and staff
    // get a task (payout-emails/stuck.ts).
    if (sent)
      await db
        .update(payoutEmailLog)
        .set({ status: 'sent', sentAt: new Date() })
        .where(eq(payoutEmailLog.id, claimed.id));
  } catch (error) {
    logger.error('Payout: continue notice failed', {
      claimId,
      ...toErrorMeta(error),
    });
  }
}
