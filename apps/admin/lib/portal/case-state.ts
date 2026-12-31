/**
 * What a case card in the Postausgang says and which chip it carries
 * (launch handover, chapter 11). One state per case: a stop comes before
 * everything else, then the recorded posting, then the firm's next step.
 */

import { fmtDate, fmtDateTime } from './format';
import { ORIGINALS_LABEL, type OriginalsState } from './originals-texts';

export interface CaseStateInput {
  lawFirmRef: string | null;
  blocked?: { text: string; reason: string } | null;
  onHold?: boolean;
  downloadedAt?: string | null;
  /** The pack the firm downloaded is still the current one. */
  packFrozen?: boolean;
  firmSubmittedAt?: string | null;
  availableUntil?: string | null;
  /** Two papers the client signs by hand; null: not needed. */
  originals?: { state: OriginalsState } | null;
}

export type CaseStateKind =
  | 'stopped'
  | 'posted'
  | 'originals'
  | 'needs_reference'
  | 'ready'
  | 'to_post';

export interface CaseState {
  kind: CaseStateKind;
  label: string;
  /** Second line under the label. */
  detail: string | null;
  tone: 'blue' | 'gray' | 'green' | 'warn' | 'stop';
}

export const DO_NOT_SEND = 'Bitte versenden Sie diesen Antrag nicht.';

export function caseState(c: CaseStateInput): CaseState {
  if (!c.firmSubmittedAt && (c.blocked || c.onHold))
    return {
      kind: 'stopped',
      label: 'Versand gesperrt',
      detail: c.blocked?.reason
        ? `${DO_NOT_SEND} ${c.blocked.reason}.`
        : DO_NOT_SEND,
      tone: 'stop',
    };
  if (c.firmSubmittedAt)
    return {
      kind: 'posted',
      label: `Versandt am ${fmtDate(c.firmSubmittedAt)}`,
      detail: c.availableUntil
        ? `Verfügbar bis ${fmtDateTime(c.availableUntil)}`
        : null,
      tone: 'green',
    };
  if (c.originals && c.originals.state !== 'received')
    return {
      kind: 'originals',
      label: ORIGINALS_LABEL[c.originals.state],
      detail: null,
      tone: 'warn',
    };
  if (!c.lawFirmRef?.trim())
    return {
      kind: 'needs_reference',
      label: 'Aktenzeichen eintragen',
      detail: null,
      tone: 'warn',
    };
  if (c.downloadedAt && c.packFrozen)
    return {
      kind: 'to_post',
      label: 'Versand ausstehend',
      detail: null,
      tone: 'gray',
    };
  return {
    kind: 'ready',
    label: 'Bereit zum Download',
    detail: null,
    tone: 'blue',
  };
}

/**
 * The firm holds a pack with an old Aktenzeichen: the pack was replaced
 * and the Aktenzeichen was saved after the last download. A pack replaced
 * for another reason (ATLAES corrected something) does not count.
 */
export function referenceChanged(
  c: CaseStateInput,
  events: { event: string; createdAt: string | null }[]
): boolean {
  if (!c.downloadedAt || c.packFrozen || c.firmSubmittedAt) return false;
  const last = (event: string) =>
    Math.max(
      0,
      ...events
        .filter((e) => e.event === event && e.createdAt)
        .map((e) => new Date(e.createdAt!).getTime())
    );
  return last('reference_set') > last('downloaded');
}
