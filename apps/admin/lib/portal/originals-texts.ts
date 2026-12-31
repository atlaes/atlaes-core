/**
 * Two paper originals in the law-firm portal. German wording from the
 * launch handover v1.2, chapter 11; ORIGINALS_REFERENCE is ours (the
 * number the client writes on the envelope).
 */
import { fmtDate, todayBerlin } from './format';

export type OriginalsState = 'awaited' | 'incomplete' | 'received';

export interface FirmOriginals {
  state: OriginalsState;
  /** Day of the last receipt once both are here. */
  receivedOn: string | null;
  papers: Record<
    PaperKey,
    { state: 'awaited' | 'received' | 'problem'; receivedOn: string | null }
  >;
}

export const ORIGINALS_LABEL: Record<
  Exclude<OriginalsState, 'received'>,
  string
> = {
  awaited: 'Originale ausstehend',
  incomplete: 'Originale unvollständig',
};
export const ORIGINALS_REPLACE =
  'Vollmacht und Zahlungserklärung im Original erforderlich. Bitte ersetzen Sie die markierten Seiten vor dem Versand.';
export const ORIGINALS_RECEIVED = 'Originale per Post erhalten';
export const ORIGINALS_DATE = 'Eingangsdatum';
export const ORIGINALS_CONFIRM = 'Eingang bestätigen';
export const ORIGINALS_DEFECT =
  'Bitte wenden Sie sich an ATLAES. Der Antrag kann noch nicht versandt werden.';
export const ORIGINALS_REFERENCE = 'Referenz';
export const originalsConfirmed = (day: string) =>
  `Eingang am ${fmtDate(day)} bestätigt`;

export const PAPER_LABELS = [
  ['poa', 'Vollmacht'],
  ['payment', 'Zahlungserklärung'],
] as const;
export type PaperKey = (typeof PAPER_LABELS)[number][0];

/** Papers the firm can still confirm. */
export const openPapers = (o: FirmOriginals): PaperKey[] =>
  PAPER_LABELS.map(([k]) => k).filter((k) => o.papers[k].state !== 'received');

/** The server refuses the posting as well. */
export const postingWaitsForOriginals = (
  o: FirmOriginals | null | undefined
): boolean => !!o && o.state !== 'received';

/** A day that can be the day of receipt. */
export const isReceiptDay = (iso: string): boolean =>
  !!iso && iso <= todayBerlin();
