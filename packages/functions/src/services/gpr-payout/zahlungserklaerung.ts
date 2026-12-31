/**
 * Zahlungserklärung (payment instruction), "Refund decision & payout
 * release" v1.5 of 18 Dec 2026, step 4: German first (authoritative),
 * English translation below it in the same PDF, one signature event. Both
 * languages render the same figures, account and estimate.
 *
 * Positions: 1 ATLAES amount to the ATLAES IBAN with the invoice number
 * as Verwendungszweck; 2 Vividius fee retained (omitted for a small
 * refund or once retained, the rest renumbered); 3 remaining amount with the clause of the
 * chosen method and only the bank details that method needs.
 *
 * An additional refund gets its own instruction: it names the additional
 * amount and leaves out what earlier payouts already settled.
 *
 * The route clauses are proposed wording that Vividius has to approve. The
 * estimate of a managed conversion is an illustration: it is printed only if
 * the client saw one (addendum of 21 Dec 2026).
 *
 * `buildZahlungserklaerungText` is pure (unit tested); `render…` draws it
 * with pdf-lib and embeds the drawn signature.
 */

import { PDFDocument, PDFFont, StandardFonts, rgb } from 'pdf-lib';
import { A4 } from '../claim-pdf/constants';
import { wrapText } from '../claim-pdf/text-layout';
import type { BankAddress } from '../payout-flow/bank-validation';
import type { PriorFees } from '../payout-flow/additional-award';
import {
  computeFeeSplit,
  round2,
  type FeeConfig,
  type FeeSplit,
} from '../drv-pack/fee';

export type PayoutRoute = 'A' | 'B' | 'C';

export interface RecipientAccount {
  accountHolder: string;
  bank: string;
  /** ISO 3166-1 alpha-2. */
  country: string;
  /** IBAN or local account number. */
  accountNumber: string;
  bic?: string | null;
  /** Local bank code, where managed conversion needs one. */
  routingLabel?: string | null;
  routingValue?: string | null;
  accountType?: string | null;
  /** The bank's address (SWIFT). */
  bankAddress?: BankAddress | null;
  currency: string; // ISO 4217
}

/** Managed conversion: who receives the euros, and the agreed cost. */
export interface ManagedConversion {
  fundingAccountHolder: string;
  tier: number;
  costEur: number;
  /** null: no estimate was shown, so none is printed. */
  illustration: ConversionIllustration | null;
}

export interface ConversionIllustration {
  /** Units of the account currency per euro, conversion cost included. */
  clientRate: number;
  estimate: number;
  /** Date of the ECB reference rate (YYYY-MM-DD). */
  rateDate: string;
  quotedAt: Date;
}

export interface ZahlungserklaerungInput {
  firstName: string;
  lastName: string;
  aktenzeichen: string;
  amountReceivedEur: number;
  invoiceNumber: string;
  atlaesIban: string;
  route: PayoutRoute;
  account: RecipientAccount;
  /** Route B only. */
  conversion?: ManagedConversion | null;
  /** Direct payment above the firm's daily limit: two transfers. */
  twoTransfers?: boolean;
  /** null: unsigned draft, without date, signature line and document ID. */
  signature: { signedAt: Date; documentId: string } | null;
  feeConfig?: FeeConfig;
  /** Deregistration surcharge frozen on the release (0 = none). */
  deregistrationSurchargeEur?: number;
  /** Additional refund: the fees charged by the earlier payouts. */
  priorFees?: PriorFees | null;
  /** Missing after a transfer came back; not paid out again. */
  notReturnedEur?: number;
}

export interface ZeSection {
  heading?: string;
  lines: string[];
}

export interface ZahlungserklaerungText {
  split: FeeSplit;
  german: ZeSection[];
  english: ZeSection[];
}

export const EUR_DE = new Intl.NumberFormat('de-DE', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
export const EUR_EN = new Intl.NumberFormat('en-GB', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const BERLIN = 'Europe/Berlin';

const dateDe = (d: Date): string =>
  d.toLocaleDateString('de-DE', {
    timeZone: BERLIN,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
const dateEn = (d: Date): string =>
  d.toLocaleDateString('en-GB', {
    timeZone: BERLIN,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
/** "02.12.2026, 09:03 MEZ" / "2 Dec 2026, 09:03 CET". */
function stamp(d: Date, lang: 'de' | 'en'): string {
  const time = d.toLocaleTimeString('de-DE', {
    timeZone: BERLIN,
    hour: '2-digit',
    minute: '2-digit',
  });
  const zone =
    new Intl.DateTimeFormat('de-DE', {
      timeZone: BERLIN,
      timeZoneName: 'short',
    })
      .formatToParts(d)
      .find((p) => p.type === 'timeZoneName')?.value ?? '';
  return lang === 'de'
    ? `${dateDe(d)}, ${time} ${zone}`
    : `${dateEn(d)}, ${time} ${zone === 'MESZ' ? 'CEST' : 'CET'}`;
}

function regionName(code: string, lang: 'de' | 'en'): string {
  try {
    return new Intl.DisplayNames([lang], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** "12 Example Road, 600001 Chennai, Tamil Nadu". */
export function bankAddressText(a: BankAddress): string {
  return [a.street, [a.postalCode, a.city].filter(Boolean).join(' '), a.region]
    .filter(Boolean)
    .join(', ');
}

/** The recipient account, only what the chosen method needs. */
function accountLines(
  acc: RecipientAccount,
  route: PayoutRoute,
  lang: 'de' | 'en'
): string[] {
  const country = regionName(acc.country, lang);
  const number = [acc.accountNumber];
  if (route === 'C' && acc.bic) number.push(`BIC ${acc.bic}`);
  if (route === 'B') {
    if (acc.routingLabel && acc.routingValue)
      number.push(`${acc.routingLabel} ${acc.routingValue}`);
    if (acc.bic) number.push(`BIC ${acc.bic}`);
    number.push(acc.currency);
    if (acc.accountType) number.push(acc.accountType);
  }
  const lines = [
    `${acc.accountHolder} · ${acc.bank} · ${country}`,
    number.join(' · '),
  ];
  if (route === 'C' && acc.bankAddress)
    lines.push(
      `${lang === 'de' ? 'Anschrift der Bank' : 'Bank address'}: ${bankAddressText(acc.bankAddress)}`
    );
  return lines;
}

const nf = (lang: 'de' | 'en', digits: number) =>
  new Intl.NumberFormat(lang === 'de' ? 'de-DE' : 'en-GB', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });

function tierText(tier: number, lang: 'de' | 'en'): string {
  const p = nf(lang, 1).format(tier * 100);
  return lang === 'de' ? `${p} %` : `${p}%`;
}

const MINOR = (currency: string): number =>
  new Intl.NumberFormat('en', {
    style: 'currency',
    currency,
  }).resolvedOptions().maximumFractionDigits ?? 2;

/** The estimate as the client saw it; nothing at all without one. */
function illustrationLine(
  i: ConversionIllustration | null,
  cur: string,
  lang: 'de' | 'en'
): string[] {
  if (!i) return [];
  const estimate = nf(lang, MINOR(cur)).format(i.estimate);
  const rate = nf(lang, 4).format(i.clientRate);
  const day = new Date(`${i.rateDate}T12:00:00Z`);
  return [
    lang === 'de'
      ? `Unverbindliche Schätzung · ${estimate} ${cur} · Geschätzter Kurs 1 EUR = ${rate} ${cur} · Referenzkurs der Europäischen Zentralbank vom ${dateDe(day)}, berechnet am ${stamp(i.quotedAt, lang)}`
      : `Estimate for illustration · ${cur} ${estimate} · Estimated rate €1 = ${rate} ${cur} · European Central Bank reference rate of ${dateEn(day)}, calculated on ${stamp(i.quotedAt, lang)}`,
  ];
}

/** The clause of the chosen method; "sent" is the full remaining amount. */
function routeLines(
  input: ZahlungserklaerungInput,
  sent: number,
  lang: 'de' | 'en'
): string[] {
  const de = lang === 'de';
  const cur = input.account.currency;
  const amount = de ? `${EUR_DE.format(sent)} EUR` : `€${EUR_EN.format(sent)}`;
  const parts = input.twoTransfers
    ? [
        de
          ? `Die Auszahlung erfolgt in zwei Teilüberweisungen über insgesamt ${amount}.`
          : `The payout will be sent in two transfers totalling ${amount}.`,
      ]
    : [];
  if (input.route === 'A')
    return [
      de
        ? 'Der Restbetrag ist in Euro per SEPA auf mein unten angegebenes Konto zu überweisen.'
        : 'Transfer the remaining amount in euros by SEPA to my account below.',
      ...parts,
    ];
  if (input.route === 'C')
    return [
      de
        ? `Ich weise Vividius an, ${amount} per SWIFT in Euro auf mein unten angegebenes Konto zu überweisen. Mein Konto kann Euro empfangen. Die beteiligten Banken können Gebühren erheben.`
        : `I instruct Vividius to transfer ${amount} in euros by SWIFT to my account below. My account can receive euros. The banks involved may charge fees.`,
      ...(cur !== 'EUR'
        ? [
            de
              ? 'Meine Bank bestimmt den Wechselkurs.'
              : 'My bank sets the exchange rate.',
          ]
        : []),
      ...parts,
    ];
  const c = input.conversion;
  if (!c)
    throw new Error(
      'Managed conversion needs the agreed cost and the funding account'
    );
  const tier = tierText(c.tier, lang);
  const cost = de
    ? `${EUR_DE.format(c.costEur)} EUR`
    : `€${EUR_EN.format(c.costEur)}`;
  return de
    ? [
        `Ich weise Vividius an, den Restbetrag auf das für diese Zahlung vorgesehene Konto bei TransferMate zu überweisen. Kontoinhaber ist ${c.fundingAccountHolder}. SummitFX organisiert die Umrechnung in ${cur} und die Auszahlung auf mein unten angegebenes Konto. TransferMate führt die Umrechnung und die Überweisung aus. Die vereinbarten Umrechnungskosten von ${tier} (${cost}) sind im Wechselkurs enthalten. Der endgültige Auszahlungsbetrag richtet sich nach dem Wechselkurs zum Zeitpunkt der Umrechnung.`,
        ...illustrationLine(c.illustration, cur, lang),
        'Die Gründer von Germany Pension Refund sind auch Minderheitsgesellschafter von SummitFX.',
      ]
    : [
        `I instruct Vividius to transfer the remaining amount to the designated account at TransferMate held by ${c.fundingAccountHolder}. SummitFX arranges conversion to ${cur} and payment to my account below. TransferMate executes the conversion and transfer. The agreed conversion cost of ${tier} (${cost}) is included in the exchange rate. The final payout amount depends on the exchange rate at the time of conversion.`,
        ...illustrationLine(c.illustration, cur, lang),
        'Germany Pension Refund’s founders are also minority shareholders in SummitFX.',
      ];
}

export function buildZahlungserklaerungText(
  input: ZahlungserklaerungInput
): ZahlungserklaerungText {
  const split = computeFeeSplit(input.amountReceivedEur, input.feeConfig, {
    deregistrationSurchargeEur: input.deregistrationSurchargeEur ?? 0,
    prior: input.priorFees,
  });
  const surcharge = split.deregistrationSurcharge;
  const name = `${input.firstName} ${input.lastName}`;
  const de = (n: number) => `${EUR_DE.format(n)} EUR`;
  const en = (n: number) => `€${EUR_EN.format(n)}`;
  const additional = !!input.priorFees;
  const missing = input.notReturnedEur ?? 0;
  const payout = round2(split.clientAmount - missing);
  // Positions without an amount are left out and the rest renumbered.
  const toAtlaes = split.atlaesShare > 0;
  const retained = split.lawFirmFee > 0;
  const second = toAtlaes ? 2 : 1;
  const last = retained ? second + 1 : second;
  const sig = input.signature;

  const german: ZeSection[] = [
    {
      heading: 'Zahlungserklärung',
      lines: [`${name} · Aktenzeichen Vividius ${input.aktenzeichen}`],
    },
    {
      lines: [
        'Ich habe Vividius Rechtsanwälte Geldempfangsvollmacht für mein Beitragserstattungsverfahren gegenüber der Deutschen Rentenversicherung erteilt.',
        ...(additional
          ? [
              'Ich weise Vividius Rechtsanwälte an, den von der Deutschen Rentenversicherung bewilligten zusätzlichen Erstattungsbetrag wie folgt auszuzahlen.',
              `Zusätzlicher Erstattungsbetrag · ${de(input.amountReceivedEur)}`,
            ]
          : [
              `Ich weise Vividius Rechtsanwälte an, den von der Deutschen Rentenversicherung bewilligten Erstattungsbetrag von ${de(input.amountReceivedEur)} wie folgt auszuzahlen.`,
            ]),
      ],
    },
    ...(toAtlaes
      ? [
          {
            lines: [
              `1. Überweisung an ATLAES GmbH · ${de(split.atlaesShare)}`,
              `IBAN ${input.atlaesIban} · Verwendungszweck ${input.invoiceNumber}`,
              ...(surcharge > 0
                ? [
                    `Darin enthalten: Deregistrierung in Deutschland · ${de(surcharge)} einschließlich Umsatzsteuer`,
                  ]
                : []),
            ],
          },
        ]
      : []),
    ...(!retained
      ? []
      : [
          {
            lines: [
              `${second}. Vergütung Vividius Rechtsanwälte · ${de(split.lawFirmFee)} einschließlich Umsatzsteuer`,
              'Dieser Betrag ist als Vergütung für die Rechtsdienstleistung von Vividius einzubehalten.',
            ],
          },
        ]),
    {
      lines: [
        `${last}. Auszahlung des Restbetrags · ${de(payout)}`,
        // Figures only: a German sentence needs Vividius's approval.
        ...(missing > 0
          ? [`${de(split.clientAmount)} – ${de(missing)} = ${de(payout)}`]
          : []),
        ...routeLines(input, payout, 'de'),
      ],
    },
    {
      heading: 'Empfängerkonto',
      lines: accountLines(input.account, input.route, 'de'),
    },
  ];
  const english: ZeSection[] = [
    {
      heading: 'Payment instruction',
      lines: [`${name} · Vividius file number ${input.aktenzeichen}`],
    },
    {
      lines: [
        'I have authorised Vividius Rechtsanwälte to receive payments on my behalf in my contribution refund procedure with Deutsche Rentenversicherung.',
        ...(additional
          ? [
              'I instruct Vividius Rechtsanwälte to pay out the additional refund approved by Deutsche Rentenversicherung as follows.',
              `Additional refund amount · ${en(input.amountReceivedEur)}`,
            ]
          : [
              `I instruct Vividius Rechtsanwälte to pay out the refund of ${en(input.amountReceivedEur)} approved by Deutsche Rentenversicherung as follows.`,
            ]),
      ],
    },
    ...(toAtlaes
      ? [
          {
            lines: [
              `1. Transfer to ATLAES GmbH · ${en(split.atlaesShare)}`,
              `IBAN ${input.atlaesIban} · Payment reference ${input.invoiceNumber}`,
              ...(surcharge > 0
                ? [
                    `Including the German deregistration service · ${en(surcharge)} including VAT`,
                  ]
                : []),
            ],
          },
        ]
      : []),
    ...(!retained
      ? []
      : [
          {
            lines: [
              `${second}. Payment to Vividius Rechtsanwälte · ${en(split.lawFirmFee)} including VAT`,
              'Vividius will retain this amount as payment for its legal service.',
            ],
          },
        ]),
    {
      lines: [
        `${last}. Payout of the remaining amount · ${en(payout)}`,
        ...(missing > 0
          ? [
              `${en(split.clientAmount)} – ${en(missing)} = ${en(payout)}. An earlier transfer came back and ${en(missing)} of it did not (for example bank charges).`,
            ]
          : []),
        ...routeLines(input, payout, 'en'),
      ],
    },
    {
      heading: 'Recipient account',
      lines: accountLines(input.account, input.route, 'en'),
    },
  ];
  if (sig) {
    german.push({
      lines: [
        `Datum: ${dateDe(sig.signedAt)} · Unterschrift:`,
        `Elektronisch unterzeichnet im Kundenportal von Germany Pension Refund (ATLAES GmbH) am ${stamp(sig.signedAt, 'de')} · Dokument-ID ${sig.documentId}`,
      ],
    });
    english.push({
      lines: [
        `Date: ${dateEn(sig.signedAt)} · Signature:`,
        `Signed electronically in the Germany Pension Refund client portal (ATLAES GmbH) on ${stamp(sig.signedAt, 'en')} · Document ID ${sig.documentId}`,
      ],
    });
  }
  return { split, german, english };
}

export const TRANSLATION_LABEL =
  'English translation — the German version is authoritative.';

export const DRAFT_LABEL =
  'Entwurf, noch nicht unterzeichnet / Draft, not signed yet';

const ZE = {
  margin: 52,
  size: 10,
  small: 8,
  lh: 12.5,
  headingSize: 14,
} as const;

/** Renders both languages into `doc` (new pages as needed), embedding the drawn signature after "Unterschrift:". */
export async function renderZahlungserklaerung(
  doc: PDFDocument,
  input: ZahlungserklaerungInput,
  signaturePng?: Uint8Array | null
): Promise<ZahlungserklaerungText> {
  const text = buildZahlungserklaerungText(input);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const sig = signaturePng ? await doc.embedPng(signaturePng) : null;
  const maxWidth = A4.width - 2 * ZE.margin;

  let page = doc.addPage([A4.width, A4.height]);
  let y = A4.height - ZE.margin;
  const ensure = (needed: number) => {
    if (y - needed < ZE.margin) {
      page = doc.addPage([A4.width, A4.height]);
      y = A4.height - ZE.margin;
    }
  };
  const put = (t: string, f: PDFFont, size: number) => {
    for (const line of wrapText(t, f, size, maxWidth, { breakWords: true })) {
      ensure(ZE.lh);
      page.drawText(line, { x: ZE.margin, y: y - size, size, font: f });
      y -= ZE.lh;
    }
  };
  const block = (sections: ZeSection[]) => {
    for (const s of sections) {
      if (s.heading) {
        ensure(ZE.headingSize + 8);
        const isTitle = s === sections[0];
        put(s.heading, bold, isTitle ? ZE.headingSize : ZE.size);
        if (isTitle) y -= 4;
      }
      for (const line of s.lines) {
        const isSignatureLine = /(Unterschrift|Signature):$/.test(line);
        const isFooter =
          line.startsWith('Elektronisch') ||
          line.startsWith('Signed electronically');
        put(
          line,
          isFooter ? font : line.match(/^\d\. /) ? bold : font,
          isFooter ? ZE.small : ZE.size
        );
        if (isSignatureLine && sig) {
          const h = 36;
          ensure(h + 6);
          page.drawImage(sig, {
            x: ZE.margin,
            y: y - h,
            width: sig.width * (h / sig.height),
            height: h,
          });
          y -= h + 6;
        } else if (isSignatureLine) {
          y -= 30;
        }
      }
      y -= 8;
    }
  };

  if (!input.signature) {
    put(DRAFT_LABEL, bold, ZE.size);
    y -= 6;
  }
  block(text.german);
  ensure(40);
  y -= 6;
  page.drawLine({
    start: { x: ZE.margin, y },
    end: { x: A4.width - ZE.margin, y },
    thickness: 0.5,
    color: rgb(0.6, 0.6, 0.6),
  });
  y -= 14;
  put(TRANSLATION_LABEL, font, ZE.small);
  y -= 6;
  block(text.english);
  return text;
}
