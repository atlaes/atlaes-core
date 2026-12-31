/**
 * "Your refund documents" of one GPR payout (launch handover ch. 08): the
 * official decision, the signed instruction, the payment summary and the
 * confirmation, one by one or all together. Nothing else belongs here:
 * internal files and the application stay out, proof of payment from an
 * investigation is shown on its own.
 */

import { eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { downloadFile, getPresignedUrl } from '../../utils/s3';
import { zip } from '../../utils/zip';
import { documents } from '../../drizzle/schema/shared';
import { payoutDecisions, UPLOAD_REJECTED } from '../../drizzle/schema/payout';
import { PayoutFlowError, PayoutFlowService } from './index';
import { todayBerlin } from './deadlines';
import { readinessGated } from './readiness';
import { RefundConfirmationService } from './refund-confirmation';
import { PayoutSummaryService } from './summary';

export const REFUND_DOCUMENT_KINDS = [
  'decision',
  'instruction',
  'summary',
  'confirmation',
] as const;
export type RefundDocumentKind = (typeof REFUND_DOCUMENT_KINDS)[number];

interface RefundDocument {
  kind: RefundDocumentKind;
  name: string;
  s3Key: string;
}

const extension = (name: string) =>
  /\.[a-z0-9]{2,5}$/i.exec(name)?.[0].toLowerCase() ?? '.pdf';

export class ClientDocumentsService {
  /** What there is for this payout now, for its owner only. */
  static async list(
    userId: string,
    releaseId: string
  ): Promise<RefundDocument[]> {
    const { claim, release: r } = await PayoutFlowService.releaseForUser(
      userId,
      releaseId
    );
    if (!readinessGated(claim))
      throw new PayoutFlowError('Release not found', 404);
    const signed = r.status === 'signed';
    const [decision] = r.decisionId
      ? await db
          .select()
          .from(payoutDecisions)
          .where(eq(payoutDecisions.id, r.decisionId))
          .limit(1)
      : [];
    const [summary] = signed ? await PayoutSummaryService.live([r.id]) : [];
    const [confirmation] = signed
      ? await RefundConfirmationService.live([r.id])
      : [];
    const wanted: [RefundDocumentKind, string | null, string | null][] = [
      [
        'decision',
        decision?.claimId === claim.id && decision.source !== UPLOAD_REJECTED
          ? decision.documentId
          : null,
        null,
      ],
      [
        'summary',
        summary?.status === 'ready' ? summary.documentId : null,
        summary?.fileName ?? null,
      ],
      [
        'confirmation',
        confirmation?.status === 'ready' ? confirmation.documentId : null,
        confirmation?.fileName ?? null,
      ],
    ];
    const ids = wanted.flatMap(([, id]) => (id ? [id] : []));
    const files = ids.length
      ? await db.select().from(documents).where(inArray(documents.id, ids))
      : [];
    const found = wanted.flatMap(([kind, id, name]) => {
      const f = files.find((x) => x.id === id);
      return f
        ? [
            {
              kind,
              name:
                name ??
                `Refund-decision-${decision?.decisionDate ?? decision?.receivedAt}${extension(f.fileName)}`,
              s3Key: f.s3Key,
            },
          ]
        : [];
    });
    if (signed && r.zeS3Key)
      found.push({
        kind: 'instruction',
        name: `Signed-payment-instruction-${todayBerlin(r.signedAt ?? undefined)}.pdf`,
        s3Key: r.zeS3Key,
      });
    return found.sort(
      (a, b) =>
        REFUND_DOCUMENT_KINDS.indexOf(a.kind) -
        REFUND_DOCUMENT_KINDS.indexOf(b.kind)
    );
  }

  static async url(
    userId: string,
    releaseId: string,
    kind: string
  ): Promise<string | null> {
    const doc = (await this.list(userId, releaseId)).find(
      (d) => d.kind === kind
    );
    if (!doc) throw new PayoutFlowError('Document not available', 404);
    return getPresignedUrl(doc.s3Key, 900);
  }

  /** All of them, or an error: never a ZIP that misses one unnoticed. */
  static async all(userId: string, releaseId: string): Promise<Buffer> {
    const docs = await this.list(userId, releaseId);
    if (!docs.length) throw new PayoutFlowError('No documents yet', 404);
    return zip(
      await Promise.all(
        docs.map(async (d) => ({
          name: d.name,
          bytes: await downloadFile(d.s3Key),
        }))
      )
    );
  }
}
