import { isRealDate } from '../client-requests/rules';
import type { Span } from './rules';

const DAY = String.raw`(\d{2})\.(\d{2})\.(\d{4}|\d{2})`;
const LINE = new RegExp(String.raw`${DAY}\s*(?:-|–|—|bis)\s*${DAY}\s*(.*)$`);

/** "31.08.16" in a record means 2016, "01.10.98" means 1998. */
const isoOf = (d: string, m: string, y: string, thisYear: number): string => {
  const year =
    y.length === 4
      ? y
      : String(Number(y) + (2000 + Number(y) > thisYear ? 1900 : 2000));
  return `${year}-${m}-${d}`;
};

/**
 * Periods in the text of a letter: a line that starts one and says what it
 * was. A suggestion only: a table can be read wrongly, so staff compare
 * every line with the original before the client sees it. Pure.
 */
export function periodsInText(
  pages: { page: number; text: string }[],
  thisYear = new Date().getUTCFullYear()
): (Span & { page: number; label: string })[] {
  return pages.flatMap(({ page, text }) =>
    text.split('\n').flatMap((line) => {
      const m = LINE.exec(line.replace(/[|*]/g, ' ').trim());
      if (!m) return [];
      const from = isoOf(m[1], m[2], m[3], thisYear);
      const to = isoOf(m[4], m[5], m[6], thisYear);
      return isRealDate(from) && isRealDate(to) && from <= to
        ? [
            {
              from,
              to,
              page,
              label: m[7].replace(/\s+/g, ' ').trim().slice(0, 200),
            },
          ]
        : [];
    })
  );
}
