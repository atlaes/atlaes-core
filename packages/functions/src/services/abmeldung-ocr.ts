/**
 * Deregistration certificate (Abmeldebestätigung) OCR.
 *
 * The claim intake revision (Figma F2, O06b) reads the client's last German
 * address and move-out date from the uploaded certificate and shows them
 * for confirmation. The pack (V0901 VERS_LASTADR_1, law-firm cover sheet
 * "Left Germany") needs both, so an uploaded certificate has to fill them.
 *
 * Same pipeline as passport-ocr: Mistral OCR → classify → extract, one
 * shared time budget. The move-out date is the Auszugsdatum ("Tag des
 * Auszugs"), never the date the certificate was issued.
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

export interface AbmeldungOcrData {
  /** Street and house number of the address the client moved out of. */
  streetAddress: string;
  postalCode: string;
  city: string;
  /** Auszugsdatum, YYYY-MM-DD when it could be read. */
  moveOutDate: string;
}

export interface AbmeldungOcrResult {
  success: boolean;
  /**
   * Set when success is false. 'not_deregistration_certificate' means the
   * file was read and is something else; 'unavailable' means OCR itself
   * failed (not configured, provider error) and says nothing about the file.
   */
  reason?: 'not_deregistration_certificate' | 'unavailable';
  data?: AbmeldungOcrData;
  error?: string;
  /** The refused file is the certificate of the move in (Anmeldung). */
  registration?: boolean;
  /** Refused, but the text speaks of a move out: staff may still add it. */
  unsure?: boolean;
}

const DEFAULT_OCR_MODEL = 'mistral-ocr-latest';
const DEFAULT_EXTRACTION_MODEL = 'mistral-large-latest';
const NOT_CERTIFICATE_ERROR =
  'This does not look like a German deregistration certificate (Abmeldebestätigung). Please upload the certificate, or choose “I deregistered but don’t have the certificate”.';

const REGISTRATION_ERROR =
  'This is a registration certificate (Anmeldung), the paper for moving in. Please upload the deregistration certificate (Abmeldebestätigung), or choose “I deregistered but don’t have the certificate”.';

/** Any word of a move out, "Ab- und Anmeldung" included. */
const speaksOfMoveOut = (text: string): boolean =>
  /ab(?:zu)?meld|abgemeldet|(?<![a-zäöüß])ab\s?-|aus(?:zu)?(?:zug|zieh)|ausgezogen|(?:fort|weg)(?:zu)?(?:zug|zieh|gezogen)|verzieh|verzogen/i.test(
    text
  );

/** Speaks of a move in and nowhere of a move out. */
export function isRegistrationText(text: string): boolean {
  return (
    /anmelde?(?:best[äa]e?tigung|bescheinigung)|\banmeldung\b|\beinzug|tag des einzugs|\beingezogen/i.test(
      text
    ) && !speaksOfMoveOut(text)
  );
}

export async function extractAbmeldungData(
  fileBuffer: Buffer,
  fileName: string,
  mimeType?: string
): Promise<AbmeldungOcrResult> {
  const apiKey = process.env.MISTRAL_API_KEY;
  if (!apiKey) {
    logger.warn('MISTRAL_API_KEY not configured, skipping Abmeldung OCR');
    return {
      success: false,
      reason: 'unavailable',
      error: 'OCR service not configured',
    };
  }

  try {
    const deadline = startMistralDeadline();
    const model =
      process.env.MISTRAL_EXTRACTION_MODEL || DEFAULT_EXTRACTION_MODEL;
    const rawText = await requestMistralOcr({
      deadline,
      fileBuffer,
      fileName,
      mimeType: mimeType || inferMimeType(fileName),
      apiKey,
      ocrModel: process.env.MISTRAL_OCR_MODEL || DEFAULT_OCR_MODEL,
      label: 'Abmeldung',
    });

    const answer = isRegistrationText(rawText)
      ? 'registration'
      : await classifyAbmeldung({ rawText, apiKey, model, deadline });
    if (answer !== 'deregistration') {
      logger.warn('Uploaded file is not a deregistration certificate', {
        fileName,
      });
      const unsure = speaksOfMoveOut(rawText);
      return {
        success: false,
        reason: 'not_deregistration_certificate',
        ...(unsure ? { unsure } : {}),
        ...(answer === 'registration' && !unsure
          ? { error: REGISTRATION_ERROR, registration: true }
          : { error: NOT_CERTIFICATE_ERROR }),
      };
    }

    const data = await extractAbmeldungDetails({
      rawText,
      apiKey,
      model,
      deadline,
    });
    logger.info('Abmeldung data extracted', {
      hasStreet: !!data.streetAddress,
      hasPostalCode: !!data.postalCode,
      hasCity: !!data.city,
      hasMoveOutDate: !!data.moveOutDate,
    });
    return { success: true, data };
  } catch (error) {
    logger.error('Mistral Abmeldung OCR error:', {
      message: error instanceof Error ? error.message : String(error),
    });
    return {
      success: false,
      reason: 'unavailable',
      error: error instanceof Error ? error.message : 'OCR processing failed',
    };
  }
}

async function classifyAbmeldung(args: {
  rawText: string;
  apiKey: string;
  model: string;
  deadline: MistralDeadline;
}): Promise<'deregistration' | 'registration' | 'other'> {
  const response = await requestMistralJson({
    ...args,
    context: 'abmeldung',
    systemPrompt:
      'Decide whether OCR text is a German residence deregistration document: an Abmeldebestätigung / Abmeldebescheinigung, or a Meldebescheinigung that records a move out of an address in Germany (Auszug, Wegzug ins Ausland). An Anmeldebestätigung / Anmeldung (a move INTO an address, Einzug, without a move out of Germany) is not a deregistration. Return only JSON with keys: isDeregistration boolean, documentType string. Use documentType deregistration, registration (the Anmeldung), or other.',
    userPrompt: `Classify this OCR text before extraction:\n\n${args.rawText}`,
    errorContext: 'Mistral Abmeldung classification failed',
  });
  if (response.isDeregistration === true) return 'deregistration';
  return /^(registration|anmeld)/i.test(stringField(response.documentType))
    ? 'registration'
    : 'other';
}

async function extractAbmeldungDetails(args: {
  rawText: string;
  apiKey: string;
  model: string;
  deadline: MistralDeadline;
}): Promise<AbmeldungOcrData> {
  const response = await requestMistralJson({
    ...args,
    context: 'abmeldung',
    systemPrompt:
      'Extract from a German deregistration certificate the address in Germany the person moved OUT of (the "bisherige Wohnung" / "alte Wohnung", not a new address abroad, not the issuing office) and the move-out date. Return only JSON with these string fields: streetAddress (street and house number), postalCode (5-digit German postcode), city, moveOutDate. moveOutDate is the Auszugsdatum / "Tag des Auszugs" / "Datum des Auszugs" — never the date the certificate was issued or signed, never the date of the deregistration notice. Use ISO dates YYYY-MM-DD. Use empty strings for unknown fields.',
    userPrompt: `Extract deregistration JSON from this OCR text:\n\n${args.rawText}`,
    errorContext: 'Mistral Abmeldung extraction failed',
  });
  return normalizeAbmeldungExtraction(response);
}

/** Exported for tests. */
export function normalizeAbmeldungExtraction(
  payload: Record<string, unknown>
): AbmeldungOcrData {
  const postalCode = stringField(payload.postalCode).replace(/\s+/g, '');
  const moveOutDate = normalizeDate(stringField(payload.moveOutDate));
  return {
    streetAddress: stringField(payload.streetAddress),
    postalCode: /^\d{5}$/.test(postalCode) ? postalCode : '',
    city: stringField(payload.city),
    // Only a real calendar date reaches the claim; anything else is typed.
    moveOutDate:
      /^\d{4}-\d{2}-\d{2}$/.test(moveOutDate) &&
      !Number.isNaN(Date.parse(moveOutDate))
        ? moveOutDate
        : '',
  };
}

/**
 * The stored ocrData of an abmeldung document, or null when it has none.
 * Documents keep ocrData as JSON; this re-checks it before it reaches a
 * claim.
 */
export function abmeldungFields(ocrData: unknown): AbmeldungOcrData | null {
  if (!ocrData || typeof ocrData !== 'object') return null;
  const data = normalizeAbmeldungExtraction(ocrData as Record<string, unknown>);
  return data.streetAddress || data.city || data.moveOutDate ? data : null;
}
