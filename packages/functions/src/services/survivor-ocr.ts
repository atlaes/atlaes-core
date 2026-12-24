/**
 * Survivor claim OCR: the late spouse's death certificate and the
 * marriage certificate (Figma F2 S03/S06, Johannes' survivor intake
 * handover of 17 Dec 2026).
 *
 * Same pipeline as passport-ocr and abmeldung-ocr: Mistral OCR → classify
 * → extract, one shared time budget. What is read only pre-fills the
 * confirmation screens; the client confirms or corrects every value, and
 * the document keeps its own reading (documents.ocr_data) next to the
 * confirmed value on the claim.
 *
 * The late spouse's passport goes through passport-ocr unchanged.
 */
import { logger } from '../utils/logger';
import { startMistralDeadline, type MistralDeadline } from './mistral-chat';
import {
  inferMimeType,
  normalizeDate,
  requestMistralJson,
  requestMistralOcr,
  stringField,
} from './passport-ocr';

export interface DeathCertificateOcrData {
  firstName: string;
  lastName: string;
  /** Surname at birth when the certificate gives one. */
  birthName: string;
  /** YYYY-MM-DD dates, '' when they could not be read. */
  dateOfBirth: string;
  placeOfBirth: string;
  dateOfDeath: string;
  placeOfDeath: string;
  /** Cause of death as written on the certificate, '' when none. */
  causeOfDeath: string;
}

export interface MarriageCertificateOcrData {
  /**
   * The date this copy was issued (Ausstellungsdatum), never the wedding
   * date. Survivor claims need a copy issued after the death.
   */
  issueDate: string;
  /** Date of the marriage, kept to warn when it was read as the issue date. */
  marriageDate: string;
}

export type SurvivorOcrReason = 'wrong_document' | 'unavailable';

export interface SurvivorOcrResult<T> {
  success: boolean;
  /**
   * Set when success is false. 'wrong_document' means the file was read
   * and is something else; 'unavailable' means OCR itself failed (not
   * configured, provider error) and says nothing about the file.
   */
  reason?: SurvivorOcrReason;
  data?: T;
  error?: string;
}

const DEFAULT_OCR_MODEL = 'mistral-ocr-latest';
const DEFAULT_EXTRACTION_MODEL = 'mistral-large-latest';

export const NOT_DEATH_CERTIFICATE_ERROR =
  'This does not look like a death certificate. Please upload a clear photo or scan of the entire certificate.';
export const NOT_MARRIAGE_CERTIFICATE_ERROR =
  'This does not look like a marriage certificate. Please upload a clear photo or scan of your marriage certificate.';

interface Spec<T> {
  label: string;
  context: string;
  classifyPrompt: string;
  extractPrompt: string;
  notDocumentError: string;
  normalize: (payload: Record<string, unknown>) => T;
}

async function readDocument<T>(
  spec: Spec<T>,
  fileBuffer: Buffer,
  fileName: string,
  mimeType?: string
): Promise<SurvivorOcrResult<T>> {
  const apiKey = process.env.MISTRAL_API_KEY;
  if (!apiKey) {
    logger.warn(`MISTRAL_API_KEY not configured, skipping ${spec.label} OCR`);
    return {
      success: false,
      reason: 'unavailable',
      error: 'OCR service not configured',
    };
  }

  try {
    const deadline: MistralDeadline = startMistralDeadline();
    const model =
      process.env.MISTRAL_EXTRACTION_MODEL || DEFAULT_EXTRACTION_MODEL;
    const rawText = await requestMistralOcr({
      deadline,
      fileBuffer,
      fileName,
      mimeType: mimeType || inferMimeType(fileName),
      apiKey,
      ocrModel: process.env.MISTRAL_OCR_MODEL || DEFAULT_OCR_MODEL,
      label: spec.label,
    });

    const classified = await requestMistralJson({
      apiKey,
      model,
      deadline,
      context: spec.context,
      systemPrompt: spec.classifyPrompt,
      userPrompt: `Classify this OCR text before extraction:\n\n${rawText}`,
      errorContext: `Mistral ${spec.label} classification failed`,
    });
    if (classified.isMatch !== true) {
      logger.warn(`Uploaded file is not a ${spec.label}`, { fileName });
      return {
        success: false,
        reason: 'wrong_document',
        error: spec.notDocumentError,
      };
    }

    const extracted = await requestMistralJson({
      apiKey,
      model,
      deadline,
      context: spec.context,
      systemPrompt: spec.extractPrompt,
      userPrompt: `Extract JSON from this OCR text:\n\n${rawText}`,
      errorContext: `Mistral ${spec.label} extraction failed`,
    });
    const data = spec.normalize(extracted);
    logger.info(`${spec.label} data extracted`, {
      fields: Object.entries(data as Record<string, string>)
        .filter(([, v]) => !!v)
        .map(([k]) => k),
    });
    return { success: true, data };
  } catch (error) {
    logger.error(`Mistral ${spec.label} OCR error:`, {
      message: error instanceof Error ? error.message : String(error),
    });
    return {
      success: false,
      reason: 'unavailable',
      error: error instanceof Error ? error.message : 'OCR processing failed',
    };
  }
}

/** A real calendar date in YYYY-MM-DD, or ''. */
export function isoDateOrEmpty(value: unknown): string {
  const d = normalizeDate(stringField(value));
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) ? d : '';
}

/** Exported for tests. */
export function normalizeDeathCertificate(
  payload: Record<string, unknown>
): DeathCertificateOcrData {
  return {
    firstName: stringField(payload.firstName),
    lastName: stringField(payload.lastName),
    birthName: stringField(payload.birthName),
    dateOfBirth: isoDateOrEmpty(payload.dateOfBirth),
    placeOfBirth: stringField(payload.placeOfBirth),
    dateOfDeath: isoDateOrEmpty(payload.dateOfDeath),
    placeOfDeath: stringField(payload.placeOfDeath),
    causeOfDeath: stringField(payload.causeOfDeath),
  };
}

/** Exported for tests. */
export function normalizeMarriageCertificate(
  payload: Record<string, unknown>
): MarriageCertificateOcrData {
  const issueDate = isoDateOrEmpty(payload.issueDate);
  const marriageDate = isoDateOrEmpty(payload.marriageDate);
  return {
    // A copy can't be issued before the wedding, and the same date for
    // both is the usual misreading (wedding date taken as issue date):
    // leave the field for the client to type rather than prefill it.
    issueDate:
      issueDate && (!marriageDate || issueDate > marriageDate) ? issueDate : '',
    marriageDate,
  };
}

const DEATH_CERTIFICATE: Spec<DeathCertificateOcrData> = {
  label: 'death certificate',
  context: 'death_certificate',
  classifyPrompt:
    'Decide whether OCR text is a death certificate or an official death record (Sterbeurkunde, death registration certificate, certified extract of a death register, medical certificate of cause of death issued for registration) in any language. Return only JSON with keys: isMatch boolean, documentType string.',
  extractPrompt:
    'Extract from a death certificate the details of the person who died — never the informant, the registrar, the doctor or a spouse listed on it. Return only JSON with these string fields: firstName (given names), lastName (surname), birthName (surname at birth or maiden name if shown, else empty), dateOfBirth, placeOfBirth, dateOfDeath, placeOfDeath, causeOfDeath (as written, in the certificate language; empty if the certificate gives none). Use ISO dates YYYY-MM-DD. Never use the registration or issue date as the date of death. Use empty strings for unknown fields.',
  notDocumentError: NOT_DEATH_CERTIFICATE_ERROR,
  normalize: normalizeDeathCertificate,
};

const MARRIAGE_CERTIFICATE: Spec<MarriageCertificateOcrData> = {
  label: 'marriage certificate',
  context: 'marriage_certificate',
  classifyPrompt:
    'Decide whether OCR text is a marriage certificate or an official marriage record (Eheurkunde, Heiratsurkunde, certified extract of a marriage register) in any language. Return only JSON with keys: isMatch boolean, documentType string.',
  extractPrompt:
    'Extract two dates from a marriage certificate. issueDate is the date this copy or extract was issued, certified or printed by the registry (Ausstellungsdatum, "date of issue", "issued on", the date next to the registrar\'s signature or stamp). marriageDate is the date of the wedding (Eheschließung, "date of marriage"). They are different dates; never copy the wedding date into issueDate. Return only JSON with string fields issueDate and marriageDate, ISO YYYY-MM-DD, empty strings when unknown.',
  notDocumentError: NOT_MARRIAGE_CERTIFICATE_ERROR,
  normalize: normalizeMarriageCertificate,
};

export function extractDeathCertificateData(
  fileBuffer: Buffer,
  fileName: string,
  mimeType?: string
): Promise<SurvivorOcrResult<DeathCertificateOcrData>> {
  return readDocument(DEATH_CERTIFICATE, fileBuffer, fileName, mimeType);
}

export function extractMarriageCertificateData(
  fileBuffer: Buffer,
  fileName: string,
  mimeType?: string
): Promise<SurvivorOcrResult<MarriageCertificateOcrData>> {
  return readDocument(MARRIAGE_CERTIFICATE, fileBuffer, fileName, mimeType);
}
