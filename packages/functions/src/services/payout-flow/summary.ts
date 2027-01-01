/**
 * The client's payment summary (payout handover v1.6, 22 Dec 2026, §1–§3).
 *
 * Once the transfer to the client is recorded — the law firm's "Mark paid"
 * on the final direct SEPA/SWIFT line, or the managed conversion's onward
 * payment — the platform writes a one-page PDF, saves it in the client's
 * account and only then lets the planner send the one "Your refund is on
 * its way" e-mail. A funding transfer to TransferMate never counts.
 *
 * - "Payment Summary" (direct euro) or "Exchange & Payment Summary" (FX);
 * - masked before rendering: the account shows its last four characters;
 * - no payout ID, transaction reference, value date, staff note, logo or
 *   provider name in the file, its metadata or its name;
 * - no invented arrival date: SEPA and SWIFT carry the general timing, FX
 *   an estimate only when one was recorded;
 * - one live version per payout; a replacement withdraws the old one,
 *   which stays on file for the audit.
 */

import { and, desc, eq, inArray } from 'drizzle-orm';
import { PDFDocument, StandardFonts, rgb, type PDFFont } from 'pdf-lib';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { getPresignedUrl } from '../../utils/s3';
import { toPdfText } from '../../utils/pdf-text';
import { claimsTable } from '../../drizzle/schema/claims';
import { auditLogs, documents } from '../../drizzle/schema/shared';
import {
  payoutReleases,
  payoutSummaries,
  type PayoutAccount,
} from '../../drizzle/schema/payout';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { wrapText } from '../claim-pdf/text-layout';
import { clientTransfer, type ClientTransfer } from '../payout-queue/lines';
import type { IsoDate } from './deadlines';
import { clientDueEur } from './due';
import { readinessGated } from './readiness';

type ReleaseRow = typeof payoutReleases.$inferSelect;
export type SummaryRow = typeof payoutSummaries.$inferSelect;
export type SummaryKind = 'payment' | 'exchange_payment';

export const SUMMARY_DOCUMENT_TYPE = 'payout_payment_summary';

// ---------------------------------------------------------------- content

export interface SummaryContent {
  kind: SummaryKind;
  /** Beneficiary from the signed instruction. */
  beneficiary: string;
  /** Final dispatch date: header, filename, "Date sent". */
  dispatchedOn: IsoDate;
  method: 'SEPA' | 'SWIFT' | 'FX';
  /** Direct payments: each dated transfer (two for a split). */
  parts: { amount: number; sentOn: IsoDate }[];
  /** Euros sent (direct) or exchanged (FX). */
  totalEur: number;
  bank: string;
  bankCountry: string;
  accountLabel: string;
  accountEnding: string;
  /** FX only. */
  fx: {
    amountSent: number;
    currency: string;
    rate: string;
    expectedArrival: IsoDate | null;
  } | null;
}

const COUNTRY = new Intl.DisplayNames(['en'], { type: 'region' });
export function countryName(code: string | null | undefined): string {
  if (!code) return '';
  try {
    return COUNTRY.of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

/** Last four characters of the IBAN or account number, nothing else. */
export function maskedAccount(account: PayoutAccount | null): {
  label: string;
  ending: string;
} {
  const iban = (account?.iban || '').replace(/\s+/g, '');
  const number = (account?.accountNumber || '').replace(/\s+/g, '');
  const raw = iban || number;
  return {
    label: iban ? 'IBAN' : 'Account number',
    ending: raw.length >= 4 ? `•••• ${raw.slice(-4)}` : '••••',
  };
}

/**
 * Effective rate = amount sent ÷ euros exchanged, in decimal arithmetic
 * (no binary floating point), rounded half-up to six places.
 */
export function effectiveRate(amountSent: number, eur: number): string {
  const a = BigInt(Math.round(amountSent * 100));
  const e = BigInt(Math.round(eur * 100));
  if (e <= 0n) return '';
  const scaled = (a * 10_000_000n) / e; // seven places
  const rounded = (scaled + 5n) / 10n; // half-up to six
  const s = rounded.toString().padStart(7, '0');
  return `${s.slice(0, -6)}.${s.slice(-6)}`;
}

/** What the summary says; null while the transfer is not complete. */
export function summaryContent(
  r: Pick<
    ReleaseRow,
    | 'route'
    | 'account'
    | 'clientAmountEur'
    | 'onwardAmount'
    | 'onwardCurrency'
    | 'onwardTransferDate'
    | 'expectedArrivalDate'
  > &
    Partial<Pick<ReleaseRow, 'returnShortfallEur'>>,
  t: ClientTransfer | null
): SummaryContent | null {
  const account = (r.account as PayoutAccount | null) ?? null;
  if (!account) return null;
  const { label, ending } = maskedAccount(account);
  const base = {
    beneficiary: account.accountHolder,
    bank: account.bank,
    bankCountry: countryName(account.country),
    accountLabel: label,
    accountEnding: ending,
  };
  if (r.route === 'B') {
    if (!r.onwardTransferDate || r.onwardAmount === null || !r.onwardCurrency)
      return null;
    const eur = clientDueEur(r);
    const sent = Number(r.onwardAmount);
    return {
      ...base,
      kind: 'exchange_payment',
      method: 'FX',
      dispatchedOn: r.onwardTransferDate,
      parts: [],
      totalEur: eur,
      fx: {
        amountSent: sent,
        currency: r.onwardCurrency,
        rate: effectiveRate(sent, eur),
        expectedArrival: r.expectedArrivalDate ?? null,
      },
    };
  }
  if (!t?.completedOn) return null;
  return {
    ...base,
    kind: 'payment',
    method: r.route === 'C' ? 'SWIFT' : 'SEPA',
    dispatchedOn: t.completedOn,
    parts: t.parts.map((p) => ({ amount: p.amount, sentOn: p.paidOn! })),
    totalEur: Math.round(t.total * 100) / 100,
    fx: null,
  };
}

export function summaryFileName(kind: SummaryKind, on: IsoDate): string {
  return kind === 'payment'
    ? `Payment-Summary-${on}.pdf`
    : `Exchange-and-Payment-Summary-${on}.pdf`;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
export function longDate(iso: IsoDate): string {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

export function money(amount: number, currency: string): string {
  return `${currency} ${new Intl.NumberFormat('en-GB', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount)}`;
}

export const ARRIVAL_COPY = {
  SEPA: {
    short: 'Usually within one banking day',
    long: 'Standard SEPA transfers usually arrive within one banking day. Bank cut-off times, weekends and public holidays can affect when the money reaches your account.',
  },
  SWIFT: {
    short: 'Can take several banking days',
    long: 'International transfers can take several banking days, depending on the banks involved and local public holidays.',
  },
} as const;
const SWIFT_FEES =
  'Intermediary banks or your bank may deduct fees, so the amount credited to your account may be lower than the amount sent.';
const CONFIRM =
  'Once the money arrives, please confirm receipt in your account. If it takes longer than expected, reply to our email so we can check the transfer for you.';
const SPLIT =
  'Your refund was sent in two transfers, which may arrive separately.';
const FOOTER =
  'This summary records when the payment was sent. Only you can confirm receipt.';

/** Rows and paragraphs, exactly as rendered (tests read these). */
export function summaryLayout(c: SummaryContent): {
  title: string;
  subtitle: string;
  highlight: [string, string][];
  sections: { title: string; rows: [string, string][] }[];
  paragraphs: { title: string; lines: string[] };
  footer: string;
} {
  const subtitle = `${c.beneficiary}  |  ${longDate(c.dispatchedOn)}`;
  const recipient: [string, string][] = [
    ['Account holder', c.beneficiary],
    ['Bank', c.bank],
    ['Bank country', c.bankCountry],
    [c.accountLabel, c.accountEnding],
  ];
  if (c.fx) {
    const fx = c.fx;
    return {
      title: 'Exchange & Payment Summary',
      subtitle,
      highlight: [
        ['Amount sent', money(fx.amountSent, fx.currency)],
        ...(fx.expectedArrival
          ? ([['Expected arrival', longDate(fx.expectedArrival)]] as [
              string,
              string,
            ][])
          : []),
      ],
      sections: [
        {
          title: 'Exchange details',
          rows: [
            ['Amount exchanged', money(c.totalEur, 'EUR')],
            ['Effective exchange rate', `1 EUR = ${fx.rate} ${fx.currency}`],
            [`${fx.currency} proceeds`, money(fx.amountSent, fx.currency)],
          ],
        },
        {
          title: 'Transfer details',
          rows: [
            ['Date sent', longDate(c.dispatchedOn)],
            ['Description', 'German pension refund'],
            ['Amount sent', money(fx.amountSent, fx.currency)],
          ],
        },
        { title: 'Recipient details', rows: recipient },
      ],
      paragraphs: {
        title: 'When to expect your refund',
        lines: [
          fx.expectedArrival
            ? `We expect the funds to reach your account by ${longDate(fx.expectedArrival)}. Your bank may take a little longer.`
            : 'International transfers can take several banking days, depending on the banks involved and local public holidays.',
          CONFIRM,
        ],
      },
      footer: FOOTER,
    };
  }
  const split = c.parts.length > 1;
  const transferRows: [string, string][] = split
    ? [
        ...c.parts.map(
          (p, i) =>
            [
              `${i === 0 ? 'First' : i === 1 ? 'Second' : `Transfer ${i + 1}`} transfer, ${longDate(p.sentOn)}`,
              money(p.amount, 'EUR'),
            ] as [string, string]
        ),
        ['Payment method', `${c.method} transfer`],
        ['Description', 'German pension refund'],
        ['Total sent', money(c.totalEur, 'EUR')],
      ]
    : [
        ['Date sent', longDate(c.dispatchedOn)],
        ['Payment method', `${c.method} transfer`],
        ['Description', 'German pension refund'],
        ['Amount sent', money(c.totalEur, 'EUR')],
      ];
  const timing = ARRIVAL_COPY[c.method as 'SEPA' | 'SWIFT'];
  return {
    title: 'Payment Summary',
    subtitle,
    highlight: [
      [split ? 'Total sent' : 'Amount sent', money(c.totalEur, 'EUR')],
      ['Estimated arrival', timing.short],
    ],
    sections: [
      { title: 'Transfer details', rows: transferRows },
      { title: 'Recipient details', rows: recipient },
    ],
    paragraphs: {
      title: 'When to expect your refund',
      lines: [
        ...(split ? [SPLIT] : []),
        timing.long,
        ...(c.method === 'SWIFT' ? [SWIFT_FEES] : []),
        CONFIRM,
      ],
    },
    footer: FOOTER,
  };
}

// ---------------------------------------------------------------- PDF

const NAVY = rgb(0.086, 0.176, 0.271);
const MINT = rgb(0.902, 0.957, 0.945);
const TEAL = rgb(0.059, 0.482, 0.424);
const GREY = rgb(0.38, 0.42, 0.47);
const RULE = rgb(0.87, 0.89, 0.9);

export async function renderSummaryPdf(c: SummaryContent): Promise<Uint8Array> {
  const L = summaryLayout(c);
  const doc = await PDFDocument.create();
  // No producer, creator or keywords that name the platform or a provider.
  doc.setTitle(L.title);
  doc.setProducer('');
  doc.setCreator('');
  const page = doc.addPage([595.28, 841.89]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = page.getWidth();
  const M = 46;
  const txt = (
    s: string,
    x: number,
    y: number,
    size: number,
    f: PDFFont,
    color = NAVY
  ) => page.drawText(toPdfText(s), { x, y, size, font: f, color });
  const right = (s: string, y: number, size: number, f: PDFFont) => {
    const t = toPdfText(s);
    page.drawText(t, {
      x: W - M - f.widthOfTextAtSize(t, size),
      y,
      size,
      font: f,
      color: NAVY,
    });
  };

  // Header
  page.drawRectangle({
    x: 0,
    y: 841.89 - 108,
    width: W,
    height: 108,
    color: NAVY,
  });
  txt(L.title, M, 841.89 - 52, 22, bold, rgb(1, 1, 1));
  const sub = wrapText(L.subtitle, font, 12, W - 2 * M);
  sub.forEach((line, i) =>
    txt(line, M, 841.89 - 78 - i * 15, 12, font, rgb(1, 1, 1))
  );

  // Highlight panel
  let y = 841.89 - 108 - 22;
  page.drawRectangle({
    x: M,
    y: y - 90,
    width: W - 2 * M,
    height: 90,
    color: MINT,
  });
  L.highlight.forEach(([label, value], i) => {
    const x = M + 18 + i * ((W - 2 * M) / 2);
    txt(label, x, y - 26, 9.5, bold, TEAL);
    const big = i === 0;
    const lines = wrapText(value, bold, big ? 20 : 12, (W - 2 * M) / 2 - 30);
    lines.forEach((l, k) =>
      txt(l, x, y - (big ? 56 : 50) - k * 15, big ? 20 : 12, bold)
    );
  });
  y -= 90 + 28;

  // Sections
  for (const s of L.sections) {
    txt(s.title, M, y, 13, bold);
    y -= 24;
    for (const [label, value] of s.rows) {
      txt(label, M, y, 10.5, font, GREY);
      const maxW = (W - 2 * M) * 0.6;
      const lines = wrapText(value, bold, 10.5, maxW);
      lines.forEach((l, k) => right(l, y - k * 14, 10.5, bold));
      y -= 22 + (lines.length - 1) * 14;
    }
    y -= 2;
    page.drawLine({
      start: { x: M, y: y + 8 },
      end: { x: W - M, y: y + 8 },
      thickness: 0.7,
      color: RULE,
    });
    y -= 18;
  }

  // When to expect your refund
  txt(L.paragraphs.title, M, y, 13, bold);
  y -= 22;
  for (const para of L.paragraphs.lines) {
    for (const l of wrapText(para, font, 10.5, W - 2 * M)) {
      txt(l, M, y, 10.5, font, GREY);
      y -= 15;
    }
    y -= 8;
  }

  // Footer
  page.drawLine({
    start: { x: M, y: 70 },
    end: { x: W - M, y: 70 },
    thickness: 0.7,
    color: RULE,
  });
  txt(L.footer, M, 52, 9.5, font, GREY);
  return doc.save();
}

// ---------------------------------------------------------------- service

export interface SummaryActor {
  id: string | null;
}

/** A version still "pending" after this was cut off and is written again. */
export const SUMMARY_STUCK_MS = 10 * 60_000;

const LIVE = ['pending', 'ready', 'failed'] as const;

export class PayoutSummaryService {
  /** The live summary of each payout (pending, ready or failed). */
  static async live(releaseIds: string[]): Promise<SummaryRow[]> {
    if (!releaseIds.length) return [];
    return db
      .select()
      .from(payoutSummaries)
      .where(
        and(
          inArray(payoutSummaries.releaseId, releaseIds),
          inArray(payoutSummaries.status, [...LIVE])
        )
      );
  }

  static async history(releaseId: string): Promise<SummaryRow[]> {
    return db
      .select()
      .from(payoutSummaries)
      .where(eq(payoutSummaries.releaseId, releaseId))
      .orderBy(desc(payoutSummaries.version));
  }

  /**
   * The transfer to the client is recorded: write the summary once. A
   * repeated save, a job retry or a second click finds the live row and
   * does nothing; a failed one is retried here.
   */
  static async onDispatched(
    releaseId: string,
    actor: SummaryActor = { id: null }
  ): Promise<SummaryRow | null> {
    const [r] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.id, releaseId))
      .limit(1);
    if (!r || r.status !== 'signed') return null;
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, r.claimId))
      .limit(1);
    if (!claim || !readinessGated(claim)) return null;
    const t = clientTransfer(
      await db
        .select()
        .from(payoutLines)
        .where(eq(payoutLines.payoutReleaseId, r.id))
    );
    const content = summaryContent(r, t);
    if (!content) return null;

    const [live] = await this.live([r.id]);
    if (
      live?.status === 'ready' ||
      (live?.status === 'pending' &&
        Date.now() - live.createdAt.getTime() < SUMMARY_STUCK_MS)
    )
      return live;
    let row = live ?? null;
    if (!row) {
      const [last] = await this.history(r.id);
      try {
        [row] = await db
          .insert(payoutSummaries)
          .values({
            releaseId: r.id,
            version: (last?.version ?? 0) + 1,
            kind: content.kind,
            dispatchedOn: content.dispatchedOn,
            fileName: summaryFileName(content.kind, content.dispatchedOn),
            createdBy: actor.id,
          })
          .returning();
      } catch {
        // A concurrent save created it first.
        return (await this.live([r.id]))[0] ?? null;
      }
    }
    return this.render(row, claim, content, actor);
  }

  private static async render(
    row: SummaryRow,
    claim: typeof claimsTable.$inferSelect,
    content: SummaryContent,
    actor: SummaryActor
  ): Promise<SummaryRow> {
    try {
      const bytes = Buffer.from(await renderSummaryPdf(content));
      // Stored under the client's documents; the payout view lists it.
      const { PayoutFlowService } = await import('./index');
      const documentId = await PayoutFlowService.storeFile(
        claim,
        'summary',
        { name: row.fileName, type: 'application/pdf', bytes },
        SUMMARY_DOCUMENT_TYPE,
        null
      );
      const [done] = await db
        .update(payoutSummaries)
        .set({ status: 'ready', documentId, readyAt: new Date(), error: null })
        .where(this.unfinished(row.id))
        .returning();
      // Withdrawn or finished by someone else meanwhile: that stands.
      if (!done) return await this.current(row);
      await this.audit(actor, 'payout_summary_saved', claim.id, {
        releaseId: row.releaseId,
        summaryId: row.id,
        version: row.version,
        documentId,
      });
      return done;
    } catch (error) {
      logger.error('[PayoutSummary] render failed', toErrorMeta(error));
      const message =
        error instanceof Error ? error.message.slice(0, 500) : 'failed';
      const [failed] = await db
        .update(payoutSummaries)
        .set({ status: 'failed', error: message })
        .where(this.unfinished(row.id))
        .returning();
      return failed ?? (await this.current(row));
    }
  }

  private static unfinished(id: string) {
    return and(
      eq(payoutSummaries.id, id),
      inArray(payoutSummaries.status, ['pending', 'failed'])
    );
  }

  private static async current(row: SummaryRow): Promise<SummaryRow> {
    const [now] = await db
      .select()
      .from(payoutSummaries)
      .where(eq(payoutSummaries.id, row.id));
    return now ?? row;
  }

  /**
   * Wrong document: access is withdrawn at once. The row and the file
   * stay for the audit; `onDispatched` (or `replace`) writes a new
   * version.
   */
  static async withdraw(
    releaseId: string,
    reason: string,
    actor: SummaryActor
  ): Promise<number> {
    const rows = await db
      .update(payoutSummaries)
      .set({
        status: 'withdrawn',
        withdrawnAt: new Date(),
        withdrawnBy: actor.id,
        withdrawnReason: reason.slice(0, 300),
      })
      .where(
        and(
          eq(payoutSummaries.releaseId, releaseId),
          inArray(payoutSummaries.status, [...LIVE])
        )
      )
      .returning({
        id: payoutSummaries.id,
        claimId: payoutSummaries.releaseId,
      });
    if (rows.length) {
      const [r] = await db
        .select({ claimId: payoutReleases.claimId })
        .from(payoutReleases)
        .where(eq(payoutReleases.id, releaseId))
        .limit(1);
      if (r)
        await this.audit(actor, 'payout_summary_withdrawn', r.claimId, {
          releaseId,
          reason,
        });
    }
    return rows.length;
  }

  /** Staff: withdraw the current version and write a new one. */
  static async replace(
    releaseId: string,
    reason: string,
    actor: SummaryActor
  ): Promise<SummaryRow | null> {
    await this.withdraw(releaseId, reason, actor);
    return this.onDispatched(releaseId, actor);
  }

  /** Presigned link for the payout's owner; ready summaries only. */
  static async clientUrl(
    claimId: string,
    userId: string,
    releaseId: string
  ): Promise<string | null> {
    const [row] = await db
      .select({ s3Key: documents.s3Key })
      .from(payoutSummaries)
      .innerJoin(
        payoutReleases,
        eq(payoutReleases.id, payoutSummaries.releaseId)
      )
      .innerJoin(documents, eq(documents.id, payoutSummaries.documentId))
      .where(
        and(
          eq(payoutSummaries.releaseId, releaseId),
          eq(payoutSummaries.status, 'ready'),
          eq(payoutReleases.claimId, claimId),
          eq(documents.userId, userId)
        )
      )
      .limit(1);
    return row ? getPresignedUrl(row.s3Key, 900) : null;
  }

  /** Staff preview of any version (withdrawn ones included). */
  static async staffUrl(summaryId: string): Promise<string | null> {
    const [row] = await db
      .select({ s3Key: documents.s3Key })
      .from(payoutSummaries)
      .innerJoin(documents, eq(documents.id, payoutSummaries.documentId))
      .where(eq(payoutSummaries.id, summaryId))
      .limit(1);
    return row ? getPresignedUrl(row.s3Key, 900) : null;
  }

  private static async audit(
    actor: SummaryActor,
    action: string,
    claimId: string,
    details: Record<string, unknown>
  ) {
    await db.insert(auditLogs).values({
      userId: actor.id,
      action,
      resource: 'claim',
      resourceId: claimId,
      details,
    });
  }
}
