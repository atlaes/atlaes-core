/**
 * Ops attach a German deregistration certificate (Abmeldebestätigung) to a
 * GPR (drv_refund) claim from the admin claim page: the certificate ATLAES
 * obtained through the deregistration service, or one the client sent by
 * e-mail.
 *
 * - The file is stored as the claim's 'abmeldung' document, owned by the
 *   client, so it is listed on the client's account Documents page
 *   ("Deregistration (Abmeldung)") and can be downloaded there.
 * - It runs the same OCR as the client's upload. A file that is clearly
 *   not a certificate is refused; when OCR is unavailable the file is kept
 *   and ops type the data in the DRV pack data card.
 * - What OCR read fills the pack's empty last German address and move-out
 *   date (never a value already on the case), unless the pack is frozen.
 */
import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { db } from '../utils/db';
import { uploadFile } from '../utils/s3';
import { logger, toErrorMeta } from '../utils/logger';
import { auditLogs, documents } from '../drizzle/schema/shared';
import {
  claimsTable,
  claimWorkflowStates,
  resolveCaseType,
} from '../drizzle/schema/claims';
import {
  abmeldungFields,
  extractAbmeldungData,
  type AbmeldungOcrData,
} from './abmeldung-ocr';
import { filesChanged } from './claim-checks';
import { putCurrentDocument } from './claim-document-versions';
import { syncUploadTask } from './unchecked-uploads';
import {
  deregistrationChargeOf,
  type DeregistrationCharge,
} from './deregistration-charge';
import { frozenReason } from './drv-pack-data-admin';
import { withSurvivorPack } from './survivor-pack';

export const ABMELDUNG_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
export const ABMELDUNG_UPLOAD_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
]);

const PACK_FIELDS = {
  germanStreet: 'streetAddress',
  germanPostalCode: 'postalCode',
  germanCity: 'city',
  moveOutDate: 'moveOutDate',
} as const;
type PackField = keyof typeof PACK_FIELDS;

export class AbmeldungAdminError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409
  ) {
    super(message);
  }
}

export interface AbmeldungAttachResult {
  documentId: string;
  fileName: string;
  /** What OCR read; null when it could not read the file. */
  read: AbmeldungOcrData | null;
  /** Pack fields this upload filled (empty fields only). */
  filled: PackField[];
  /** Why the pack data was left alone, if it was. */
  packNote: string | null;
  /** Whether the paid service still lacks its charge; null: not known. */
  charge: DeregistrationCharge | null;
}

export class AbmeldungAdminService {
  static async attach(
    claimId: string,
    adminUserId: string,
    file: File,
    /** ATLAES obtained it as the paid service; not one the client sent. */
    paidService = false
  ): Promise<AbmeldungAttachResult> {
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    if (!claim) throw new AbmeldungAdminError('Claim not found', 404);
    if (resolveCaseType(claim) !== 'drv_refund') {
      throw new AbmeldungAdminError(
        'A deregistration certificate is only attached to German pension refund (DRV) claims',
        409
      );
    }
    if (file.size > ABMELDUNG_UPLOAD_MAX_BYTES) {
      throw new AbmeldungAdminError('The file is larger than 10 MB', 400);
    }
    if (!ABMELDUNG_UPLOAD_TYPES.has(file.type)) {
      throw new AbmeldungAdminError('Upload a PDF, JPG or PNG file', 400);
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const ocr = await extractAbmeldungData(buffer, file.name, file.type);
    // Unsure: staff know the paper, and it goes on without what was read.
    if (
      !ocr.success &&
      ocr.reason === 'not_deregistration_certificate' &&
      !ocr.unsure
    ) {
      throw new AbmeldungAdminError(
        'This does not look like a German deregistration certificate (Abmeldebestätigung)',
        400
      );
    }
    const ocrData = ocr.success ? (ocr.data ?? null) : null;
    const read = abmeldungFields(ocrData);

    const frozen = frozenReason(claim);
    const patch: Partial<Record<PackField, string>> = {};
    // The certificate is the client's; the pack needs the late spouse's data.
    const { survivorPack } = await withSurvivorPack(claim);
    if (read && !frozen && !survivorPack) {
      for (const [field, key] of Object.entries(PACK_FIELDS) as Array<
        [PackField, keyof AbmeldungOcrData]
      >) {
        const value = read[key];
        if (value && !claim[field]) patch[field] = value;
      }
    }
    const filled = Object.keys(patch) as PackField[];

    const ext = file.name.split('.').pop()?.toLowerCase() || 'bin';
    const s3Key = `claims/${claimId}/abmeldung/${randomUUID()}.${ext}`;
    await uploadFile(s3Key, buffer, file.type);

    const now = new Date();
    const doc = await db.transaction(async (tx: any) => {
      const [doc] = await tx
        .insert(documents)
        .values({
          // The client's document: listed and downloadable in their account.
          userId: claim.userId,
          fileName: file.name,
          fileType: file.type,
          fileSize: file.size,
          s3Key,
          documentType: 'abmeldung',
          status: 'completed',
          ocrData,
        })
        .returning();
      await putCurrentDocument(tx, {
        claimId,
        role: 'abmeldung',
        documentId: doc.id,
        by: adminUserId,
        reason: 'Replaced by ATLAES',
      });
      await syncUploadTask(tx, claimId, {
        actorId: adminUserId,
        reason: 'Replaced by ATLAES',
      });
      await filesChanged(tx, claimId, {
        actorId: adminUserId,
        reason: 'Deregistration certificate added by ATLAES',
      });
      await tx
        .update(claimsTable)
        .set({
          ...patch,
          ...(frozen ? {} : { abmeldungMethod: 'uploaded' }),
          updatedAt: now,
        })
        .where(eq(claimsTable.id, claimId));
      await tx.insert(claimWorkflowStates).values({
        claimId,
        state: claim.status,
        previousState: claim.status,
        triggeredBy: 'admin',
        metadata: {
          adminUserId,
          action: 'abmeldung_attached',
          documentId: doc.id,
          filled: patch,
          paidService,
        },
      });
      await tx.insert(auditLogs).values({
        userId: adminUserId,
        action: 'claim_abmeldung_attached',
        resource: 'claim',
        resourceId: claimId,
        details: {
          documentId: doc.id,
          fileName: file.name,
          ocrRead: read !== null,
          filled: patch,
          paidService,
        },
      });
      return doc;
    });

    logger.info('Abmeldung attached by ops', {
      claimId,
      documentId: doc.id,
      ocrRead: read !== null,
      filled,
    });

    let packNote: string | null = null;
    if (frozen) {
      packNote = `${frozen} The certificate is on the case, but the pack data was not changed.`;
    } else if (survivorPack) {
      packNote =
        'Nothing was filled from the certificate: the survivor pack needs the late spouse’s address and date. If the certificate is the late spouse’s, enter them below.';
    } else if (!read) {
      packNote =
        'The certificate could not be read automatically. Enter the address and move-out date below.';
    } else if (filled.length < Object.keys(PACK_FIELDS).length) {
      packNote =
        'Fields that already had a value were kept. Compare them with the certificate below.';
    }
    return {
      documentId: doc.id,
      fileName: file.name,
      read,
      filled,
      packNote,
      // The certificate is saved: a problem here is no failed upload.
      charge: await deregistrationChargeOf(claimId).catch((error) => {
        logger.error('Deregistration charge not checked', {
          claimId,
          ...toErrorMeta(error),
        });
        return null;
      }),
    };
  }
}
