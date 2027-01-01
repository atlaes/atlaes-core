import { Hono } from 'hono';
import { randomUUID } from 'crypto';
import { logger } from '../utils/logger';
import { authMiddleware } from '../middleware/auth';
import { siteOf } from '../middleware/service-site';
import { listOwnDocuments } from '../services/own-documents';
import { db } from '../utils/db';
import { documents } from '../drizzle/schema/shared';
import {
  extractPassportData,
  PassportOCRResult,
} from '../services/passport-ocr';
import {
  extractAbmeldungData,
  AbmeldungOcrResult,
} from '../services/abmeldung-ocr';
import {
  extractDeathCertificateData,
  extractMarriageCertificateData,
  type DeathCertificateOcrData,
  type MarriageCertificateOcrData,
  type SurvivorOcrResult,
} from '../services/survivor-ocr';
import { isOwnGprClaim } from '../services/orders';
import { uploadFile, deleteFile } from '../utils/s3';

const documentsRouter = new Hono();

// Document type validation
const documentTypes = [
  'passport',
  'payslip',
  'abmeldung',
  'bank_statement',
  'certified_id_form',
  // Surviving-spouse claims (handover 17 Dec 2026)
  'death_certificate',
  'deceased_passport',
  'marriage_certificate',
  'other',
] as const;

/**
 * Upload a document
 * POST /api/documents/upload
 *
 * Accepts multipart/form-data with:
 * - file: The file to upload
 * - documentType: The type of document (optional)
 * - manualVerification + claimId: keep a file that was not recognised, on
 *   the client's own GPR claim only (optional)
 */
documentsRouter.post('/upload', authMiddleware, async (c) => {
  try {
    const user = c.get('user');

    // Parse multipart form data
    const formData = await c.req.formData();
    const file = formData.get('file');
    const documentType = formData.get('documentType') as string | null;

    if (!file || !(file instanceof File)) {
      return c.json(
        {
          success: false,
          error: 'No file provided',
        },
        400
      );
    }

    // Validate file size (max 10MB)
    const maxSize = 10 * 1024 * 1024; // 10MB
    if (file.size > maxSize) {
      return c.json(
        {
          success: false,
          error: 'File size exceeds 10MB limit',
        },
        400
      );
    }

    // Validate file type
    const allowedTypes = [
      'application/pdf',
      'image/jpeg',
      'image/png',
      'image/jpg',
    ];
    if (!allowedTypes.includes(file.type)) {
      return c.json(
        {
          success: false,
          error: 'Invalid file type. Allowed: PDF, JPG, PNG',
        },
        400
      );
    }

    // "Continue with manual verification" (GPR): a file the check does not
    // recognise is kept and flagged for staff instead of refused.
    // The claim it is for is named: other services keep refusing.
    const manualVerification =
      formData.get('manualVerification') === 'true' &&
      (await isOwnGprClaim(formData.get('claimId'), user.id));
    let notRecognised = false;
    const refuse = (error: string | undefined, detail?: 'registration') => {
      if (manualVerification) {
        notRecognised = true;
        return null;
      }
      return c.json(
        {
          success: false,
          error,
          code: 'not_recognised',
          ...(detail ? { detail } : {}),
          ocr: null,
        },
        400
      );
    };

    // Get file buffer for OCR processing
    const fileBuffer = Buffer.from(await file.arrayBuffer());

    // If this is a passport or national ID upload, verify and extract first.
    // Do not persist a file or document record if it is not an identity document.
    let ocrResult: PassportOCRResult | null = null;
    // The late spouse's passport is read the same way as the applicant's. An
    // ID card or an expired date is settled later, for the applicant only
    // (services/intake-checks.ts).
    if (documentType === 'passport' || documentType === 'deceased_passport') {
      logger.info('Triggering passport OCR...');
      ocrResult = await extractPassportData(fileBuffer, file.name, file.type);
      if (!ocrResult.success && ocrResult.reason === 'not_identity_document') {
        logger.warn('Passport OCR rejected the file:', ocrResult.error);
        const refused = refuse(ocrResult.error || 'Passport OCR failed');
        if (refused) return refused;
      }
      if (!ocrResult.success) {
        // OCR is down or failed on its own side. Keep the file so the client
        // can type the details by hand instead of being stuck on this step.
        logger.warn('Passport OCR unavailable, saving without data:', {
          error: ocrResult.error,
        });
      } else {
        logger.info('Passport OCR completed successfully');
      }
    }

    // Deregistration certificate: read the last German address and the
    // move-out date for the confirmation screen (F2 O06b). A file that is
    // clearly something else is refused like a non-passport; when OCR is
    // down the file is kept and the client types the details.
    let abmeldungResult: AbmeldungOcrResult | null = null;
    if (documentType === 'abmeldung') {
      abmeldungResult = await extractAbmeldungData(
        fileBuffer,
        file.name,
        file.type
      );
      if (
        !abmeldungResult.success &&
        abmeldungResult.reason === 'not_deregistration_certificate'
      ) {
        const refused = refuse(
          abmeldungResult.error,
          abmeldungResult.registration ? 'registration' : undefined
        );
        if (refused) return refused;
      }
      if (!abmeldungResult.success) {
        logger.warn('Abmeldung OCR unavailable, saving without data:', {
          error: abmeldungResult.error,
        });
      }
    }
    // Surviving spouse: the death certificate pre-fills the late spouse's
    // details (S03b), the marriage certificate its issue date (S06). A
    // file that is clearly something else is refused; when OCR is down
    // the file is kept and the client types the details.
    let survivorResult: SurvivorOcrResult<
      DeathCertificateOcrData | MarriageCertificateOcrData
    > | null = null;
    if (
      documentType === 'death_certificate' ||
      documentType === 'marriage_certificate'
    ) {
      survivorResult =
        documentType === 'death_certificate'
          ? await extractDeathCertificateData(fileBuffer, file.name, file.type)
          : await extractMarriageCertificateData(
              fileBuffer,
              file.name,
              file.type
            );
      if (
        !survivorResult.success &&
        survivorResult.reason === 'wrong_document'
      ) {
        const refused = refuse(survivorResult.error);
        if (refused) return refused;
      }
      if (!survivorResult.success) {
        logger.warn(`${documentType} OCR unavailable, saving without data:`, {
          error: survivorResult.error,
        });
      }
    }
    const ocr = ocrResult ?? abmeldungResult ?? survivorResult;

    // Generate a unique S3 key (in production, this would upload to S3)
    const fileExtension = file.name.split('.').pop() || 'bin';
    const s3Key = `documents/${user.id}/${randomUUID()}.${fileExtension}`;

    // Upload file to S3
    await uploadFile(s3Key, fileBuffer, file.type);

    // Create document record in database
    const [document] = await db
      .insert(documents)
      .values({
        userId: user.id,
        fileName: file.name,
        fileType: file.type,
        fileSize: file.size,
        s3Key: s3Key,
        documentType: documentType || null,
        ocrData: ocr?.success ? ocr.data : null,
        uncheckedReason: notRecognised ? 'not_recognised' : null,
        status: 'completed', // In production, might be 'pending' until OCR processes
      })
      .returning();

    logger.info(`Document uploaded: ${document.id} by user ${user.id}`);

    return c.json({
      success: true,
      document: {
        id: document.id,
        fileName: document.fileName,
        fileType: document.fileType,
        fileSize: document.fileSize,
        documentType: document.documentType,
        status: document.status,
        createdAt: document.createdAt,
      },
      ocr: ocr?.success ? ocr.data : null,
      // Client-facing: the provider's raw message stays in the logs.
      ocrError:
        ocr && !ocr.success
          ? 'We could not read your document automatically. Please enter the details yourself.'
          : undefined,
    });
  } catch (error) {
    logger.error('Document upload error:', error);
    return c.json(
      {
        success: false,
        error:
          error instanceof Error ? error.message : 'Failed to upload document',
      },
      500
    );
  }
});

/**
 * Get user's documents
 * GET /api/documents
 */
documentsRouter.get('/', authMiddleware, async (c) => {
  try {
    const user = c.get('user');
    const userDocuments = await listOwnDocuments(user.id, siteOf(c));

    return c.json({
      success: true,
      documents: userDocuments,
    });
  } catch (error) {
    logger.error('Get documents error:', error);
    return c.json(
      {
        success: false,
        error:
          error instanceof Error ? error.message : 'Failed to get documents',
      },
      500
    );
  }
});

/**
 * Delete a document
 * DELETE /api/documents/:id
 */
documentsRouter.delete('/:id', authMiddleware, async (c) => {
  try {
    const user = c.get('user');
    const documentId = c.req.param('id');
    const { eq, and } = await import('drizzle-orm');

    // Verify the document belongs to the user
    const [doc] = await db
      .select()
      .from(documents)
      .where(and(eq(documents.id, documentId), eq(documents.userId, user.id)))
      .limit(1);

    if (!doc) {
      return c.json(
        {
          success: false,
          error: 'Document not found',
        },
        404
      );
    }

    // Ops-generated files (letters, payout statements, correspondence,
    // extras) are stored under the client's userId too, but under
    // claims/... keys. Clients may delete only what they uploaded here.
    if (!doc.s3Key?.startsWith(`documents/${user.id}/`)) {
      return c.json(
        {
          success: false,
          error: 'This document cannot be deleted.',
        },
        403
      );
    }

    // Database first: a document still attached to a claim (or used as
    // correspondence, a signature source, ...) is protected by a foreign
    // key. Deleting the S3 object first left such claims pointing at a
    // file that no longer exists.
    try {
      await db
        .delete(documents)
        .where(
          and(eq(documents.id, documentId), eq(documents.userId, user.id))
        );
    } catch (error) {
      const code =
        (error as { code?: string; cause?: { code?: string } })?.code ??
        (error as { cause?: { code?: string } })?.cause?.code;
      if (code === '23503') {
        return c.json(
          {
            success: false,
            error:
              'This document is attached to a claim and cannot be deleted. Replace it in the claim instead.',
          },
          409
        );
      }
      throw error;
    }

    if (doc.s3Key) {
      try {
        await deleteFile(doc.s3Key);
      } catch (error) {
        // The record is gone; an orphaned object is harmless.
        logger.warn('Deleted document record but S3 delete failed', {
          documentId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    logger.info(`Document deleted: ${documentId} by user ${user.id}`);

    return c.json({
      success: true,
      message: 'Document deleted successfully',
    });
  } catch (error) {
    logger.error('Delete document error:', error);
    return c.json(
      {
        success: false,
        error:
          error instanceof Error ? error.message : 'Failed to delete document',
      },
      500
    );
  }
});

export default documentsRouter;
