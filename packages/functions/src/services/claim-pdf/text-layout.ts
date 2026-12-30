import type { PDFFont } from 'pdf-lib';
import { toPdfText } from '../../utils/pdf-text';

/**
 * Greedy word-wrap; preserves explicit \n breaks. A word wider than the
 * line runs over the margin, unless `breakWords` splits it (the firm's
 * Aktenzeichen can be 100 characters without a space).
 */
export function wrapText(
  text: string,
  font: PDFFont,
  size: number,
  maxWidth: number,
  { breakWords = false }: { breakWords?: boolean } = {}
): string[] {
  const lines: string[] = [];
  const fits = (s: string) => font.widthOfTextAtSize(s, size) <= maxWidth;
  for (const paragraph of toPdfText(text, { multiline: true }).split('\n')) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (breakWords && !fits(word)) {
        // Fill the line that is already begun, then go on below.
        let line = current ? `${current} ` : '';
        for (const ch of word) {
          if (line && !fits(line + ch)) {
            lines.push(line.trimEnd());
            line = '';
          }
          line += ch;
        }
        current = line;
      } else if (!current || fits(candidate)) {
        current = candidate;
      } else {
        lines.push(current);
        current = word;
      }
    }
    lines.push(current);
  }
  return lines;
}
