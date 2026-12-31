/**
 * The short letter of a second application, and the file for the law firm.
 * The German text is not approved: it is a setting (`refiling`) and empty.
 * Never write one here. The page carries the text only, no letterhead and
 * no signature: the firm has not confirmed its rules for either.
 */

import { PDFDocument, StandardFonts } from 'pdf-lib';
import { A4 } from '../claim-pdf/constants';
import {
  appendImageAsA4Page,
  appendPdfNormalizedToA4,
} from '../claim-pdf/normalize-a4';
import { wrapText } from '../claim-pdf/text-layout';
import { PLACEHOLDER, type LetterFacts } from './placeholders';

/** The text filled in, and what the case does not have. */
export function writeLetter(
  text: string,
  facts: LetterFacts
): { text: string; missing: string[] } {
  const missing = new Set<string>();
  const filled = text.replace(PLACEHOLDER, (_, name: string) => {
    const value = facts[name as keyof LetterFacts]?.trim();
    if (!value) missing.add(name);
    return value || '';
  });
  return { text: filled, missing: [...missing] };
}

export interface PackFile {
  name: string;
  type: string;
  bytes: Uint8Array;
}

export const canPrint = (type: string): boolean =>
  /^(application\/pdf|image\/(png|jpe?g))$/i.test(type);

export async function buildRefilingPack(
  letter: string,
  files: PackFile[]
): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  const font = await out.embedFont(StandardFonts.Helvetica);
  const size = 11;
  const lineHeight = size * 1.35;
  const margin = 70;
  let page = out.addPage([A4.width, A4.height]);
  let y = A4.height - margin;
  for (const line of wrapText(letter, font, size, A4.width - 2 * margin, {
    breakWords: true,
  })) {
    if (y < margin) {
      page = out.addPage([A4.width, A4.height]);
      y = A4.height - margin;
    }
    page.drawText(line, { x: margin, y, size, font });
    y -= lineHeight;
  }
  for (const f of files) {
    if (f.type.toLowerCase() === 'application/pdf')
      await appendPdfNormalizedToA4(out, f.bytes);
    else
      await appendImageAsA4Page(
        out,
        f.bytes,
        f.type.toLowerCase() as 'image/png' | 'image/jpeg' | 'image/jpg'
      );
  }
  return out.save();
}
