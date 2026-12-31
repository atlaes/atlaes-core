/**
 * German wording of the texts the payout queue writes on a transfer line
 * (lines.ts, `remarks`, MISSING). The lines keep the English text: staff
 * and older rows use it. Only what the law firm sees is translated here:
 * its queue and its CSV export. A text typed by a person stays as it is.
 */

/** "€2,500" or "€1,234.5" → "2.500 €", "1.234,50 €". */
function euroDe(en: string): string {
  const n = Number(en.replace(/[€,\s]/g, ''));
  if (!Number.isFinite(n)) return en;
  const cents = !Number.isInteger(n);
  return `${n.toLocaleString('de-DE', {
    minimumFractionDigits: cents ? 2 : 0,
    maximumFractionDigits: 2,
  })} €`;
}

const RULES: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/^Additional refund$/, () => 'Weitere Erstattung'],
  [
    /^Fee capped at (€[\d.,]+)$/,
    (m) => `ATLAES-Gebühr auf ${euroDe(m[1])} begrenzt`,
  ],
  [
    /^Small refund — annual settlement$/,
    () => 'Kleine Erstattung – Jahresabrechnung',
  ],
  [
    /^Incl\. (€[\d.,]+) deregistration service$/,
    (m) => `Inkl. ${euroDe(m[1])} Abmeldeservice`,
  ],
  [/^SEPA in EUR$/, () => 'EUR-Konto'],
  [/^SEPA in EUR \(([A-Z]{3}) account\)$/, (m) => `${m[1]}-Konto`],
  [/^SummitFX managed conversion to ([A-Z]{3})$/, (m) => `Zielwährung ${m[1]}`],
  [/^SWIFT in EUR$/, () => 'EUR-Konto (SWIFT)'],
  [/^SWIFT in EUR \(([A-Z]{3}) account\)$/, (m) => `${m[1]}-Konto (SWIFT)`],
  // Lines written before the launch. No internal route numbers (launch
  // handover, ch. 11).
  [/^([A-Z]{3}) account — route 1$/, (m) => `${m[1]}-Konto`],
  [/^Route 2 — conversion to ([A-Z]{3})$/, (m) => `Zielwährung ${m[1]}`],
  [/^([A-Z]{3}) account — route 3 \(SWIFT\)$/, (m) => `${m[1]}-Konto (SWIFT)`],
  [/^Bank address: (.+)$/, (m) => `Bankanschrift: ${m[1]}`],
  [
    /^Invoice set to paid( \(Lexoffice\))?$/,
    (m) => `Rechnung als bezahlt markiert${m[1] ?? ''}`,
  ],
  [/^ATLAES IBAN not configured$/, () => 'IBAN von ATLAES fehlt'],
  [
    /^Collection account not in provider register$/,
    () => 'Sammelkonto nicht hinterlegt',
  ],
  [/^Invoice number pending$/, () => 'Rechnungsnummer folgt'],
  [
    /^No account on the payment instruction$/,
    () => 'Kein Konto in der Zahlungsanweisung',
  ],
  [/^(.+) collection account$/, (m) => `${m[1]}-Sammelkonto`],
];

function partDe(text: string): string {
  for (const [re, de] of RULES) {
    const m = text.match(re);
    if (m) return de(m);
  }
  return text;
}

export function firmLineText(text: string): string;
export function firmLineText(text: string | null): string | null;
export function firmLineText(text: string | null): string | null {
  return text === null ? null : text.split(' · ').map(partDe).join(' · ');
}

/**
 * The [Grund] after "Überweisung gesperrt. Bitte nicht überweisen." when
 * staff gave none for the firm. Drafts: ATLAES has to approve them. The
 * internal reason of a hold is never shown to the firm.
 */
const HOLD_REASON = 'ATLAES prüft die Auszahlung.';
const HOLD_REASON_RETURNED = 'Eine frühere Überweisung kam zurück.';

export function firmHoldReason(
  hold: { firmReason: string | null; kind: string } | null | undefined
): string {
  return (
    hold?.firmReason?.trim() ||
    (hold?.kind === 'returned_payment' ? HOLD_REASON_RETURNED : HOLD_REASON)
  );
}
