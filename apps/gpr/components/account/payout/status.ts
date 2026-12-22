/**
 * Payout status after the signature (refund decision & payout release
 * v1.5, screens 5 and 6). Texts are the spec's; lines marked "chrome" are
 * ours. No release date is ever worked out: an arrival date is shown only
 * when it came with the transfer.
 */

import type {
  PayoutDelay,
  PayoutState,
  PayoutTransfer,
  RefundHistoryEntry,
} from '@/lib/payout-api';
import { formatLongDate } from '../format';
import { REFUND_COPY, eur } from './copy';

export const RECEIVED_COPY = {
  title: 'Your part is done — we’ll take it from here.',
  thanks:
    'Thank you for signing your payment instruction. We’ll now prepare your payout.',
  estimate: 'This usually takes around 10 working days.',
  email:
    'We’ll email you once your refund has been sent, with a link to your payment summary.',
  nothing: 'There’s nothing more you need to do.',
  download: 'Download signed instruction',
  confirmation: 'Download payment confirmation',
  summary: 'View payment summary',
  back: 'Back to my case',
};

/** Replaces the usual estimate once staff recorded a reason and a date. */
export const delayText = (d: PayoutDelay) =>
  `Preparing your payout may take longer than usual. ${d.reason} We’ll update you by ${formatLongDate(d.updateBy)}.`;

/** "When will I receive my refund?" on screens 2 and 4. */
export const whenText = (data: Pick<PayoutState, 'gated' | 'release'>) =>
  REFUND_COPY.when(
    data.gated,
    data.release?.delay ? delayText(data.release.delay) : null
  );

export type StatusKey =
  | 'preparing'
  | 'part_sent'
  | 'processing'
  | 'on_its_way'
  | 'confirmed'
  | 'received'
  | 'checking';

export interface PayoutStatusText {
  key: StatusKey;
  title: string;
  lines: string[];
}

/** Handover v1.6 §3: the summary is saved; timing as the e-mail says it. */
function summaryLines(t: PayoutTransfer): string[] {
  const doc =
    t.summary === 'exchange_payment'
      ? 'exchange and payment summary'
      : 'payment summary';
  const split = t.route !== 'B' && t.parts.length > 1;
  const sent = split
    ? `We sent your refund in two transfers. The final transfer was sent on ${formatLongDate(t.sentOn)}. The two amounts may arrive separately.`
    : `Your refund was sent on ${formatLongDate(t.sentOn)}.`;
  const timing =
    t.route === 'B'
      ? t.expectedArrival
        ? `We expect the funds to reach your account by ${formatLongDate(t.expectedArrival)}.`
        : null
      : t.route === 'C'
        ? 'International transfers can take several banking days, depending on the banks involved. Intermediary banks or your bank may deduct fees, so the amount credited may be lower than the amount sent.'
        : 'Standard SEPA transfers usually arrive within one banking day.';
  return [
    `${sent} We’ve saved your ${doc} in your account.`,
    ...(timing ? [timing] : []),
    'Once the money arrives, please confirm receipt below. If it takes longer than expected, contact us and we’ll check for you.',
  ];
}

export function payoutStatus(t: PayoutTransfer): PayoutStatusText {
  if (t.receiptStatus === 'confirmed')
    return {
      key: 'received',
      title: 'Thank you for confirming receipt',
      lines: ['We’ve recorded that your refund arrived.'],
    };
  if (t.receiptStatus === 'not_received')
    return {
      key: 'checking',
      title: 'We’re checking your transfer',
      lines: t.delay
        ? [
            `${t.delay.reason} We’ll update you by ${formatLongDate(t.delay.updateBy)}.`,
          ]
        : ['We’ll update you as soon as we know more.'],
    };
  if (t.stage === 'sent' && t.summary)
    return {
      key: 'confirmed',
      title: 'Your refund is on its way',
      lines: summaryLines(t),
    };
  if (t.stage === 'sent' && t.confirmed)
    return {
      key: 'confirmed',
      title: 'Your payment confirmation is available',
      lines: [
        'Good news! Your refund transfer has been processed. You can now view the payment confirmation in your account.',
        t.expectedArrival
          ? 'Please let us know when the funds arrive. If they haven’t arrived shortly after the expected date, contact us and we’ll check for you.'
          : 'Please let us know when the funds arrive. If you have any concerns, contact us and we’ll check for you.',
      ],
    };
  if (t.stage === 'sent')
    return {
      key: 'on_its_way',
      title: 'Your transfer is on its way',
      lines: [
        `Your payment was sent on ${formatLongDate(t.sentOn)}. We’ll add the confirmation to your account as soon as it’s available.`,
      ],
    };
  if (t.stage === 'part_sent')
    return {
      key: 'part_sent',
      title:
        t.parts.filter((p) => p.sentOn).length > 1
          ? 'Transfers sent'
          : 'First transfer sent',
      lines: [
        `We’ve sent ${eur(t.amountSent ?? 0)} of ${eur(t.amountEur)}. The remaining ${eur(t.amountEur - (t.amountSent ?? 0))} will follow in ${t.parts.length > 2 ? 'further transfers' : 'a second transfer'}.`,
        ...(t.delay ? [delayText(t.delay)] : []),
      ],
    };
  if (t.stage === 'funding')
    return {
      key: 'processing',
      title: 'Your payout is being processed',
      lines: [
        `The law firm has sent the funds to the payment partner. We’ll let you know when your transfer to ${t.bank ?? 'your bank'} has been sent.`,
        ...(t.delay ? [delayText(t.delay)] : []),
      ],
    };
  return {
    key: 'preparing',
    title: RECEIVED_COPY.title,
    lines: [
      RECEIVED_COPY.thanks,
      `${t.delay ? delayText(t.delay) : RECEIVED_COPY.estimate} ${RECEIVED_COPY.email}`,
      RECEIVED_COPY.nothing,
    ],
  };
}

/** Chip of one payout in the refund history. */
export function historyStatus(
  h: Pick<RefundHistoryEntry, 'open' | 'transfer'>
): {
  key: StatusKey | 'open';
  label: string;
} {
  if (h.open)
    return { key: 'open', label: h.open === 'review' ? 'Review' : 'To sign' };
  if (!h.transfer) return { key: 'processing', label: 'In progress' };
  const { key } = payoutStatus(h.transfer);
  if (key === 'checking') return { key, label: 'Being checked' };
  return h.transfer.stage === 'sent'
    ? { key: 'received', label: 'Paid' }
    : { key: 'processing', label: 'In progress' };
}

/** Status line on the account page. */
export const accountStatus = (t: PayoutTransfer): string => {
  const s = payoutStatus(t);
  return s.key === 'preparing' ? 'Your payout is being prepared' : s.title;
};

export interface TimelineStep {
  label: string;
  done: boolean;
  note: string | null;
}

export function payoutTimeline(t: PayoutTransfer): TimelineStep[] {
  const day = (iso: string | null) => (iso ? formatLongDate(iso) : null);
  const first = t.parts.length > 1 ? t.parts[0].sentOn : null;
  const sent = t.stage === 'sent';
  const received = t.receiptStatus === 'confirmed';
  return [
    {
      label: 'Payment instruction received',
      done: true,
      note: day(t.signedAt),
    },
    ...(t.route === 'B'
      ? [
          {
            label: 'Funds sent to the payment partner',
            done: !!t.fundedOn,
            note: day(t.fundedOn),
          },
        ]
      : []),
    ...(t.parts.length > 1
      ? [{ label: 'First transfer sent', done: !!first, note: day(first) }]
      : []),
    {
      label: 'Your transfer is on its way',
      done: sent,
      note: day(t.sentOn),
    },
    {
      label: t.summary
        ? 'Payment summary saved'
        : 'Payment confirmation available',
      done: t.confirmed,
      note: day(t.confirmedOn),
    },
    {
      label: 'Received',
      done: received,
      note: received
        ? day(t.receiptStatusOn)
        : sent && !t.receiptStatus
          ? 'Waiting for you'
          : null,
    },
  ];
}
