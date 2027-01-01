/**
 * German spelling of the figures in `tokens.json`, for the pages written in
 * German. The store keeps the English form only, so a refresh of the figures
 * changes every page in one place.
 *
 *   tDe('M-04.mean')         → '11.351,19 €'
 *   tDe('M-12.pct')          → '78,0 %'
 *   tDe('M-04.calculatedOn') → '25. November 2026'
 *
 * Throws on a form it does not know, like `t()`, so that an English figure
 * never reaches a German page.
 */
import { t, TokenError } from './tokens';

const MONTHS: Record<string, string> = {
  January: 'Januar',
  February: 'Februar',
  March: 'März',
  April: 'April',
  May: 'Mai',
  June: 'Juni',
  July: 'Juli',
  August: 'August',
  September: 'September',
  October: 'Oktober',
  November: 'November',
  December: 'Dezember',
};

/** 11,351.19 → 11.351,19 */
const deNumber = (n: string) =>
  n.replace(/[.,]/g, (c) => (c === ',' ? '.' : ','));

const NUM = '(\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)';

const FORMS: [RegExp, (...groups: string[]) => string][] = [
  [new RegExp(`^${NUM}$`), (n) => deNumber(n)],
  [new RegExp(`^${NUM}%$`), (n) => `${deNumber(n)} %`],
  [new RegExp(`^${NUM}/5$`), (n) => `${deNumber(n)}/5`],
  [new RegExp(`^€${NUM}$`), (n) => `${deNumber(n)} €`],
  [new RegExp(`^over €${NUM}$`), (n) => `über ${deNumber(n)} €`],
  [new RegExp(`^€${NUM} million$`), (n) => `${deNumber(n)} Millionen Euro`],
  [
    new RegExp(`^(\\d{1,2}) (${Object.keys(MONTHS).join('|')}) (\\d{4})$`),
    (d, m, y) => `${d}. ${MONTHS[m]} ${y}`,
  ],
  [
    new RegExp(`^(${Object.keys(MONTHS).join('|')}) (\\d{4})$`),
    (m, y) => `${MONTHS[m]} ${y}`,
  ],
];

/** One English display form in German. */
export function toGerman(value: string): string {
  for (const [form, write] of FORMS) {
    const m = form.exec(value);
    if (m) return write(...m.slice(1));
  }
  throw new TokenError(`No German form for the figure "${value}"`);
}

export const tDe = (path: string): string => toGerman(t(path));
