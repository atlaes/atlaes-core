/**
 * German messages for the law-firm portal. The API answers in English and
 * staff use the same routes, so the portal never shows the server's text:
 * known answers are translated here, everything else becomes the German
 * fallback of the screen.
 */

import { DATA_CHECK } from './correction-texts';
import { fmtDate } from './format';
import { ORIGINALS_DEFECT } from './originals-texts';
import { transferBlockedText } from './payout-hold';
import { beforeSignature, limitTooSmall } from './transfers';

export const SESSION_EXPIRED =
  'Ihre Sitzung ist abgelaufen. Bitte melden Sie sich erneut an.';
export const NO_ACCESS = 'Sie haben keinen Zugriff auf diesen Bereich.';
export const NETWORK_BLOCKED =
  'Der Zugriff ist nur aus dem freigegebenen Netzwerk möglich.';
export const LOAD_FAILED =
  'Die Daten konnten nicht geladen werden. Bitte versuchen Sie es erneut.';
export const SAVE_FAILED =
  'Die Angaben konnten nicht gespeichert werden. Bitte versuchen Sie es erneut.';
export const CHANGED =
  'Die Angaben haben sich geändert. Bitte laden Sie die Ansicht neu.';
export const TOO_MANY =
  'Zu viele Anfragen. Bitte versuchen Sie es später erneut.';
export const LINK_EXPIRED =
  'Dieser Link ist abgelaufen. Bitte fordern Sie einen neuen Anmeldelink an.';
export const SAVE_UNKNOWN =
  'Der Status konnte nicht bestätigt werden. Bitte laden Sie die Übersicht neu und prüfen Sie den Eintrag. Führen Sie die Überweisung nicht erneut aus.';
export const DOCUMENT_UNAVAILABLE =
  'Das Dokument ist derzeit nicht verfügbar. Bitte versuchen Sie es erneut.';
export const PACK_FAILED =
  'Die Unterlagen konnten nicht erstellt werden. Bitte versuchen Sie es erneut.';
const WAIT_FOR_ATLAES = 'Bitte wenden Sie sich an ATLAES.';
const PACK_INCOMPLETE = 'Es fehlen noch Angaben für die Antragsunterlagen.';
const ORDER_CHANGED =
  'Die Zahlungsanweisung wurde geändert. Bitte prüfen Sie die aktuellen Angaben.';
const ACCOUNT_CHANGED =
  'Das Konto wurde geändert. Bitte laden Sie die Ansicht neu und prüfen Sie das neue Konto.';
export const LINK_UNCHECKED =
  'Der Anmeldelink konnte nicht geprüft werden. Bitte versuchen Sie es erneut.';
export const AZ_DUPLICATE =
  'Dieses Aktenzeichen ist bereits bei einem anderen Mandat eingetragen.';

const RECEIPT_DAY = 'Bitte geben Sie ein gültiges Eingangsdatum ein.';

/** "ATLAES wurde informiert" only when the server says that it did. */
export const missingDataAction = (reported: boolean | undefined) =>
  reported ? 'ATLAES wurde informiert.' : WAIT_FOR_ATLAES;

/** The message asks the reader to load the view again. */
export const needsReload = (message: string | null): boolean =>
  message !== null &&
  [CHANGED, SAVE_UNKNOWN, ORDER_CHANGED, ACCOUNT_CHANGED].includes(message);

const A1002_TOO_OLD =
  'Die Beglaubigung des Formulars A1002 ist zu alt. Bitte versenden Sie diesen Antrag nicht. ATLAES wurde informiert.';
const RAN_OUT = /certification of the A1002 is too old/;
const OUT_OF_DATE = /this pack is out of date/;

/** Next to the closed download button. */
export const downloadStopText = (reason: string): string =>
  RAN_OUT.test(reason)
    ? A1002_TOO_OLD
    : OUT_OF_DATE.test(reason)
      ? DATA_CHECK
      : 'Die Antragsunterlagen stehen zurzeit nicht zum Download bereit.';

/** Server answer → German. First match wins. */
const KNOWN: [RegExp, string | ((m: RegExpMatchArray) => string)][] = [
  // Aktenzeichen
  [
    /application was already posted, so the Aktenzeichen/,
    `Der Antrag wurde bereits versandt. Das Aktenzeichen kann nicht mehr geändert werden. ${WAIT_FOR_ATLAES}`,
  ],
  [
    /on hold, so the Aktenzeichen cannot/,
    `Der Versand ist zurzeit gesperrt. Das Aktenzeichen kann nicht geändert werden. ${WAIT_FOR_ATLAES}`,
  ],
  [
    /has ended, so the Aktenzeichen cannot/,
    `Dieses Mandat ist beendet. Das Aktenzeichen kann nicht geändert werden. ${WAIT_FOR_ATLAES}`,
  ],
  [/Aktenzeichen changed at the same moment/, CHANGED],
  [
    /Aktenzeichen holds invisible characters/,
    'Das Aktenzeichen enthält Zeichen, die nicht gedruckt werden können. Bitte geben Sie es von Hand ein.',
  ],
  [
    /Aktenzeichen is longer than (\d+)/,
    (m) => `Das Aktenzeichen darf höchstens ${m[1]} Zeichen lang sein.`,
  ],
  [/enter an Aktenzeichen/, 'Bitte geben Sie ein Aktenzeichen ein.'],
  // Pack
  [
    /Enter and save the Aktenzeichen first/,
    'Bitte speichern Sie zuerst das Aktenzeichen.',
  ],
  [
    /case data incomplete/,
    (m) =>
      `${PACK_INCOMPLETE} ${missingDataAction(/ATLAES has been informed/.test(m.input ?? ''))}`,
  ],
  [RAN_OUT, A1002_TOO_OLD],
  [OUT_OF_DATE, DATA_CHECK],
  [/Versand gesperrt/, 'Bitte versenden Sie diesen Antrag nicht.'],
  [
    /not released to|not routed via/,
    'Dieses Mandat ist für Ihre Kanzlei nicht mehr freigegeben.',
  ],
  // Paper originals
  [
    /two paper originals of this case|so new originals are needed|has to sign papers of this case again/,
    ORIGINALS_DEFECT,
  ],
  [/day of receipt|the receipt cannot be/, RECEIPT_DAY],
  // Posting date
  [
    /put this case on hold/,
    `Der Versand ist zurzeit gesperrt. Das Versanddatum kann nicht gespeichert werden. ${WAIT_FOR_ATLAES}`,
  ],
  [
    /this case has ended/,
    `Dieses Mandat ist beendet. Das Versanddatum kann nicht gespeichert werden. ${WAIT_FOR_ATLAES}`,
  ],
  [
    /download the submission package before/,
    'Bitte laden Sie zuerst die aktuellen Antragsunterlagen herunter.',
  ],
  [
    /the submission date (\d{4}-\d{2}-\d{2}) is already recorded/,
    (m) =>
      `Das Versanddatum ${fmtDate(m[1])} ist bereits gespeichert. Falls es nicht stimmt, wenden Sie sich bitte an ATLAES.`,
  ],
  [
    /submission date cannot be in the future/,
    'Das Versanddatum darf nicht in der Zukunft liegen.',
  ],
  [
    /submission date is (required|not a valid)/,
    'Bitte geben Sie ein gültiges Versanddatum ein.',
  ],
  [/changed at the same moment/, CHANGED],
  // Files
  [
    /allowed types are PDF, JPG, PNG/,
    'Bitte wählen Sie eine PDF-, JPG- oder PNG-Datei aus.',
  ],
  [/size exceeds 10MB/, 'Die Datei ist zu groß. Maximal 10 MB pro Datei.'],
  [/larger than 5 MB/, 'Die Datei ist zu groß. Maximal 5 MB pro Datei.'],
  [/file is empty|statement is empty/, 'Die Datei ist leer.'],
  [/legacy \.xls/, 'Bitte wählen Sie eine XLSX- oder CSV-Datei aus.'],
  [
    /Invalid column mapping/,
    'Bitte wählen Sie die Spalten für Wertstellung, Betrag und Verwendungszweck aus.',
  ],
  [
    /Invalid file/,
    'Die Datei konnte nicht gelesen werden. Bitte prüfen Sie die Datei und versuchen Sie es erneut.',
  ],
  // Transfers
  [
    /case is on hold at ATLAES/,
    'Überweisung gesperrt. Bitte nicht überweisen. Falls die Überweisung bereits ausgeführt wurde, wenden Sie sich bitte an ATLAES.',
  ],
  [/^This transfer has changed since you opened the page\./, ORDER_CHANGED],
  [/^The account of this transfer was changed/, ACCOUNT_CHANGED],
  [/^Part of this payout has already been sent\./, CHANGED],
  [
    /before the client signed the payment instruction \((\d{4}-\d{2}-\d{2})\)/,
    (m) => beforeSignature(m[1]),
  ],
  [
    /This transfer has no account yet/,
    'Für diese Überweisung ist noch kein Konto hinterlegt. Bitte wenden Sie sich an ATLAES.',
  ],
  [/^This debit has already been saved with other details/, CHANGED],
  [
    /transfer date is in the future/,
    'Das Ausführungsdatum darf nicht in der Zukunft liegen.',
  ],
  [/Invalid date/, 'Bitte geben Sie ein gültiges Ausführungsdatum ein.'],
  [
    /over the daily limit for (\d{4}-\d{2}-\d{2}): EUR (\d+\.\d{2}) left/,
    (m) => limitTooSmall(m[1], m[2]),
  ],
  [
    /Confirm the separate transfers first/,
    'Der Betrag liegt über dem Tageslimit. Bitte teilen Sie die Überweisung zuerst auf.',
  ],
  [
    /Record the earlier part first/,
    'Bitte erfassen Sie zuerst die frühere Teilzahlung.',
  ],
  [
    /Correct the later part first/,
    'Bitte korrigieren Sie zuerst die spätere Teilzahlung.',
  ],
  [/not marked as paid/, 'Diese Überweisung ist nicht als überwiesen erfasst.'],
  [
    /fits the daily limit and stays one/,
    'Diese Überweisung passt in das Tageslimit und bleibt eine Zahlung.',
  ],
  [
    /needs more than two days/,
    'Für diesen Betrag sind mehr als zwei Tage nötig. ATLAES legt die Aufteilung fest.',
  ],
  [
    /Use two transfers/,
    'Bitte teilen Sie den Betrag auf zwei Überweisungen auf.',
  ],
  [/say what happened/, 'Bitte geben Sie an, was passiert ist.'],
];

interface ApiErrorLike {
  isAxiosError?: boolean;
  response?: {
    status?: number;
    data?: {
      error?: unknown;
      code?: string;
      /** Of a stopped transfer: German, written for the firm. */
      reason?: string | null;
      issues?: { message?: string }[];
    };
  };
}

/** What the person at the firm reads when a request fails. */
export function portalError(error: unknown, fallback: string): string {
  const e = error as ApiErrorLike | null | undefined;
  const status = e?.response?.status;
  const data = e?.response?.data;
  if (status === 401) return SESSION_EXPIRED;
  if (status === 403)
    return data?.code === 'ip_not_allowed' ? NETWORK_BLOCKED : NO_ACCESS;
  if (status === 429) return TOO_MANY;
  if (data?.code === 'on_hold' && data.reason)
    return transferBlockedText(data.reason);
  const said = [data?.issues?.[0]?.message, data?.error].filter(
    (t): t is string => typeof t === 'string'
  );
  for (const text of said) {
    for (const [re, de] of KNOWN) {
      const m = text.match(re);
      if (m) return typeof de === 'string' ? de : de(m);
    }
  }
  return fallback;
}

/**
 * Recording a transfer: without a clear answer from the server the person
 * must not send the money again.
 */
export function transferSaveError(error: unknown): string {
  const status = (error as ApiErrorLike | null)?.response?.status;
  return status === undefined || status >= 500
    ? SAVE_UNKNOWN
    : portalError(error, SAVE_FAILED);
}

/**
 * The magic-link page. Only the server can say that a link is used up or
 * too old; without its answer the same link may still work.
 */
export function signInLinkError(status: number | undefined): {
  text: string;
  retry: boolean;
} {
  if (status === undefined || status >= 500)
    return { text: LINK_UNCHECKED, retry: true };
  if (status === 429) return { text: TOO_MANY, retry: true };
  if (status === 403) return { text: NO_ACCESS, retry: false };
  return { text: LINK_EXPIRED, retry: false };
}

export const CODE_INVALID = 'Der Code ist ungültig oder abgelaufen.';

/** Second factor (code, recovery code, set-up). */
export function twoFactorError(
  error: unknown,
  fallback = 'Die Anmeldung ist fehlgeschlagen. Bitte versuchen Sie es erneut.'
): string {
  const e = error as {
    code?: string;
    status?: number;
    attemptsLeft?: number;
  } | null;
  switch (e?.code) {
    case 'challenge_invalid':
      return SESSION_EXPIRED;
    case 'locked':
      return 'Zu viele Fehlversuche. Bitte versuchen Sie es später erneut oder wenden Sie sich an ATLAES.';
    case 'invalid_code':
      return e.attemptsLeft === undefined
        ? CODE_INVALID
        : `${CODE_INVALID} Noch ${e.attemptsLeft} ${e.attemptsLeft === 1 ? 'Versuch' : 'Versuche'}.`;
    case 'already_enrolled':
      return 'Die Authenticator-App ist bereits eingerichtet. Bitte melden Sie sich erneut an.';
    case 'not_enrolled':
      return 'Die Authenticator-App ist noch nicht eingerichtet. Bitte melden Sie sich erneut an.';
    case 'forbidden':
      return NO_ACCESS;
    case 'ip_not_allowed':
      return NETWORK_BLOCKED;
  }
  if (e?.status === 429) return TOO_MANY;
  if (e?.status === 401) return SESSION_EXPIRED;
  return fallback;
}
