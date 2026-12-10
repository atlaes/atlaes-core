/**
 * A1002 — "Lebens- und Staatsangehörigkeitsbescheinigung / Certificate of
 * Life and Nationality". Part A is pre-filled by the platform; Part B is
 * stamped by an authority in the client's country of residence, so the
 * date and signature in A3 stay empty.
 *
 * Part B I/II (passport ticked, issue and expiry date, passport number,
 * nationality) is pre-filled from the passport on file (owner, 10 Dec
 * 2026), so the client takes a form to the authority that only needs to
 * be checked against the passport, stamped and signed. Part B III and the
 * authority's place, date and signature stay empty.
 *
 * Language by residence (client rule): EN default; SP for South America and
 * Mexico (except Brazil); PG for Brazil and Mozambique. The Spanish file is
 * an AcroForm; the English file is flat (text overlay at measured label
 * positions). The Portuguese file is a scan without a text layer, so Part A
 * is drawn at positions measured on the scan (owner, 20 Oct 2026: "Can we
 * create one?"). Drawn text instead of added AcroForm fields: the pack is
 * flattened anyway, and a coordinate table is one place to adjust.
 */

import {
  PDFDocument,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFPage,
} from 'pdf-lib';
import { loadGprAsset } from './assets';
import { compactVsnr } from './register';
import {
  drawComb,
  finalizeForm,
  formatDateCompactDe,
  setTextField,
  tick,
  type CombSpec,
} from './acroform';
import { pdfTextWidth, toPdfText } from '../../utils/pdf-text';

export type A1002Language = 'en' | 'sp' | 'pg';

const SPANISH_RESIDENCE = new Set([
  'AR',
  'BO',
  'CL',
  'CO',
  'EC',
  'GY',
  'PY',
  'PE',
  'SR',
  'UY',
  'VE',
  'MX',
  'GF',
]);
const PORTUGUESE_RESIDENCE = new Set(['BR', 'MZ']);

export function a1002LanguageForResidence(residenceIso: string): A1002Language {
  const iso = residenceIso.toUpperCase();
  if (PORTUGUESE_RESIDENCE.has(iso)) return 'pg';
  if (SPANISH_RESIDENCE.has(iso)) return 'sp';
  return 'en';
}

export interface A1002Data {
  vsnr: string;
  lastName: string;
  firstName: string;
  dateOfBirth: string; // YYYY-MM-DD
  birthName?: string | null;
  /** Only the PG form has a place-of-birth box. */
  placeOfBirth?: string | null;
  address: string; // street + postal code + city on one line
  country: string;
  language: A1002Language;
  /** Part B I/II from the passport; omitted or empty leaves Part B blank. */
  passport?: A1002Passport | null;
}

export interface A1002Passport {
  number?: string | null;
  issuedOn?: string | null; // YYYY-MM-DD
  validUntil?: string | null; // YYYY-MM-DD
  /** As written in B II, in German ("Indien"). */
  nationality?: string | null;
}

/** The Part B values that are actually known, normalised for the combs. */
function partB(p: A1002Passport | null | undefined) {
  const isoDate = (d: string | null | undefined) =>
    /^\d{4}-\d{2}-\d{2}/.test(d ?? '')
      ? formatDateCompactDe(d!.slice(0, 10))
      : null;
  const number = (p?.number ?? '').replace(/\s+/g, '').toUpperCase() || null;
  const nationality = p?.nationality?.trim() || null;
  const issuedOn = isoDate(p?.issuedOn);
  const validUntil = isoDate(p?.validUntil);
  const any = Boolean(number || issuedOn || validUntil || nationality);
  return { any, number, issuedOn, validUntil, nationality };
}

export interface A1002Result {
  doc: PDFDocument;
  language: A1002Language;
  /** True when the template could not be filled. */
  manualFill: boolean;
}

/**
 * Measured on a1002-en.pdf (A4, top-origin pt): the VSNR comb has 12 cells
 * of 19.85 pt starting at x 116.2 (cells 1–3 are the PANR, left empty);
 * the date-of-birth comb has 8 cells of 19.95 pt from x 393.2.
 */
const EN_LAYOUT = {
  vsnrComb: { left: 116.2, cell: 19.85, baselineTop: 106, size: 10 },
  dobComb: { left: 393.2, cell: 19.95, baselineTop: 166, size: 10 },
  name: { x: 90, yTop: 165 },
  birthName: { x: 430, yTop: 176 },
  address: { x: 172, yTop: 207 },
  country: { x: 172, yTop: 236 },
  size: 10,
} as const;

interface PartBLayout {
  /** Reisepass box (top-left corner and side); null when the scan has it ticked. */
  passportBox: { x: number; yTop: number; side: number } | null;
  issuedOn: CombSpec & { cells: number };
  validUntil: CombSpec & { cells: number };
  number: CombSpec & { cells: number };
  nationality: CombSpec & { cells: number };
}

/**
 * Part B on a1002-en.pdf, measured on a 288 dpi render: Reisepass box
 * x 86.8–100 / y 388.3–401.5; the date combs are 8 cells from x 80 and
 * x 258.5 ending at y 464; the number comb 20 cells and the nationality
 * comb 17 cells from x 80, ending at y 510 and y 573. Cell pitch 19.8 pt.
 */
const EN_PART_B: PartBLayout = {
  passportBox: { x: 86.8, yTop: 388.3, side: 13.2 },
  issuedOn: { left: 80.0, cell: 19.81, baselineTop: 457.5, size: 10, cells: 8 },
  validUntil: {
    left: 258.5,
    cell: 19.84,
    baselineTop: 457.5,
    size: 10,
    cells: 8,
  },
  number: { left: 80.0, cell: 19.84, baselineTop: 503.5, size: 10, cells: 20 },
  nationality: {
    left: 80.0,
    cell: 19.84,
    baselineTop: 566.5,
    size: 10,
    cells: 17,
  },
};

/**
 * Part B on the a1002-pg.pdf scan (288 dpi render). The scan already
 * carries an X in the Reisepass box. Date combs: 8 cells from x 91.5
 * (pitch 19.44) and x 266.5 (19.41), ending at y 504; number comb 20
 * cells of 16.49 pt from x 91.8 ending at y 537; nationality comb 17
 * cells of 19.39 pt from x 91.8 ending at y 595.
 */
const PG_PART_B: PartBLayout = {
  passportBox: null,
  issuedOn: { left: 91.5, cell: 19.44, baselineTop: 498, size: 10, cells: 8 },
  validUntil: {
    left: 266.5,
    cell: 19.41,
    baselineTop: 498,
    size: 10,
    cells: 8,
  },
  number: { left: 91.8, cell: 16.49, baselineTop: 531, size: 10, cells: 20 },
  nationality: {
    left: 91.8,
    cell: 19.39,
    baselineTop: 589,
    size: 10,
    cells: 17,
  },
};

/**
 * One value into a comb; text longer than the comb is written as a line
 * across it, shrunk to fit, rather than cut off.
 */
function drawCombOrLine(
  page: PDFPage,
  font: PDFFont,
  text: string,
  spec: CombSpec & { cells: number }
): void {
  if ([...text].length <= spec.cells) {
    drawComb(page, font, text, spec);
    return;
  }
  const width = spec.cell * spec.cells - 4;
  let size = spec.size;
  while (size > 6 && pdfTextWidth(font, text, size) > width) size -= 0.5;
  page.drawText(toPdfText(text), {
    x: spec.left + 2,
    y: page.getHeight() - spec.baselineTop,
    size,
    font,
  });
}

function drawPartB(
  page: PDFPage,
  font: PDFFont,
  passport: A1002Passport | null | undefined,
  L: PartBLayout
): void {
  const b = partB(passport);
  if (!b.any) return;
  if (L.passportBox) {
    // An X across the box, like a hand-made cross.
    const { x, yTop, side } = L.passportBox;
    const inset = 2.5;
    const y0 = page.getHeight() - yTop - side;
    const line = (x1: number, y1: number, x2: number, y2: number) =>
      page.drawLine({
        start: { x: x1, y: y1 },
        end: { x: x2, y: y2 },
        thickness: 1.2,
        color: rgb(0, 0, 0),
      });
    line(x + inset, y0 + inset, x + side - inset, y0 + side - inset);
    line(x + inset, y0 + side - inset, x + side - inset, y0 + inset);
  }
  if (b.issuedOn) drawComb(page, font, b.issuedOn, L.issuedOn);
  if (b.validUntil) drawComb(page, font, b.validUntil, L.validUntil);
  if (b.number) drawCombOrLine(page, font, b.number, L.number);
  if (b.nationality) drawCombOrLine(page, font, b.nationality, L.nationality);
}

/**
 * Measured on the a1002-pg.pdf scan (A4 595.2 × 841.8, top-origin pt) from
 * the rule and tick positions of a 144 dpi render. The VSNR comb has 17
 * cells of 20.6 pt from x 69; like the EN form, the first three and the
 * last two are not part of the 12-character VSNR, which starts at the tall
 * tick at x 131. The date-of-birth comb has 8 cells of 21 pt from x 379.
 * Part A rows: name box x 91–309 / y 136–227; birth name and place of birth
 * x 309–547 under their labels; Anschrift y 227–252 and Land y 252–274
 * with the text right of the label.
 */
const PG_LAYOUT = {
  vsnrComb: { left: 131.0, cell: 20.6, baselineTop: 97.5, size: 10 },
  dobComb: { left: 379.0, cell: 21.0, baselineTop: 166.5, size: 10 },
  name: { x: 95, yTop: 168, lineGap: 13 },
  birthName: { x: 314, yTop: 187 },
  placeOfBirth: { x: 314, yTop: 213 },
  address: { x: 175, yTop: 235 },
  country: { x: 175, yTop: 256 },
  size: 10,
  /** Name box and right column widths: longer text is shrunk to fit. */
  maxWidth: { name: 208, right: 230, line: 365 },
} as const;

/** A comb field that falls back to plain text when the value is too long. */
function setCombText(
  form: ReturnType<PDFDocument['getForm']>,
  name: string,
  value: string | null
): void {
  if (!value) return;
  const field = form.getTextField(name);
  const max = field.getMaxLength();
  if (max !== undefined && [...value].length > max) {
    field.disableCombing();
    field.setMaxLength(undefined);
    field.setFontSize(0); // auto-size to the box
  }
  setTextField(form, name, value);
}

async function fillSpanish(data: A1002Data): Promise<PDFDocument> {
  const doc = await PDFDocument.load(loadGprAsset('a1002Sp'));
  const form = doc.getForm();
  const c = compactVsnr(data.vsnr);
  const m = /^(\d{2})(\d{6})([A-Z])(\d{3})$/.exec(c);
  if (m) {
    setTextField(form, 'PRNR_1', m[1]);
    setTextField(form, 'PRNR_2', m[2]);
    setTextField(form, 'PRNR_3', m[3]);
    setTextField(form, 'PRNR_4', m[4]);
  } else {
    setTextField(form, 'PRNR_2', c);
  }
  setTextField(form, 'Name Vorname', `${data.lastName}, ${data.firstName}`);
  setTextField(form, 'Geburtsdatum', formatDateCompactDe(data.dateOfBirth)); // 8-char comb
  setTextField(form, 'Geburtsname', data.birthName ?? '');
  setTextField(form, 'Anschrift', data.address);
  setTextField(form, 'Land', data.country);
  const b = partB(data.passport);
  if (b.any) {
    tick(form, 'Reisepass');
    setTextField(form, 'ausgestellt am', b.issuedOn); // 8-char combs
    setTextField(form, 'gültig bis', b.validUntil);
    setCombText(form, 'Nummer', b.number); // 20
    setCombText(form, 'Staatsangehörigkeit_2', b.nationality); // 17
  }
  await finalizeForm(doc);
  return doc;
}

async function fillEnglish(data: A1002Data): Promise<PDFDocument> {
  const doc = await PDFDocument.load(loadGprAsset('a1002En'));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.getPages()[0];
  const h = page.getHeight();
  const draw = (text: string, pos: { x: number; yTop: number }) =>
    page.drawText(toPdfText(text), {
      x: pos.x,
      y: h - pos.yTop - font.heightAtSize(EN_LAYOUT.size, { descender: false }),
      size: EN_LAYOUT.size,
      font,
    });
  drawComb(page, font, compactVsnr(data.vsnr), EN_LAYOUT.vsnrComb);
  draw(`${data.lastName}, ${data.firstName}`, EN_LAYOUT.name);
  drawComb(
    page,
    font,
    formatDateCompactDe(data.dateOfBirth),
    EN_LAYOUT.dobComb
  );
  if (data.birthName) draw(data.birthName, EN_LAYOUT.birthName);
  draw(data.address, EN_LAYOUT.address);
  draw(data.country, EN_LAYOUT.country);
  drawPartB(page, font, data.passport, EN_PART_B);
  return doc;
}

async function fillPortuguese(data: A1002Data): Promise<PDFDocument> {
  const doc = await PDFDocument.load(loadGprAsset('a1002Pg'));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.getPages()[0];
  const h = page.getHeight();
  const L = PG_LAYOUT;
  const draw = (
    text: string,
    pos: { x: number; yTop: number },
    maxWidth: number
  ) => {
    let size: number = L.size;
    while (size > 6 && pdfTextWidth(font, text, size) > maxWidth) size -= 0.5;
    page.drawText(toPdfText(text), {
      x: pos.x,
      y: h - pos.yTop - font.heightAtSize(size, { descender: false }),
      size,
      font,
    });
  };
  drawComb(page, font, compactVsnr(data.vsnr), L.vsnrComb);
  // The name box is tall enough for two lines: wrap before shrinking.
  const name = `${data.lastName}, ${data.firstName}`;
  if (pdfTextWidth(font, name, L.size) <= L.maxWidth.name) {
    draw(name, L.name, L.maxWidth.name);
  } else {
    draw(`${data.lastName},`, L.name, L.maxWidth.name);
    draw(
      data.firstName,
      { x: L.name.x, yTop: L.name.yTop + L.name.lineGap },
      L.maxWidth.name
    );
  }
  drawComb(page, font, formatDateCompactDe(data.dateOfBirth), L.dobComb);
  if (data.birthName) draw(data.birthName, L.birthName, L.maxWidth.right);
  if (data.placeOfBirth)
    draw(data.placeOfBirth, L.placeOfBirth, L.maxWidth.right);
  draw(data.address, L.address, L.maxWidth.line);
  draw(data.country, L.country, L.maxWidth.line);
  drawPartB(page, font, data.passport, PG_PART_B);
  return doc;
}

export async function buildA1002(data: A1002Data): Promise<A1002Result> {
  if (data.language === 'sp') {
    return { doc: await fillSpanish(data), language: 'sp', manualFill: false };
  }
  if (data.language === 'pg') {
    return {
      doc: await fillPortuguese(data),
      language: 'pg',
      manualFill: false,
    };
  }
  return { doc: await fillEnglish(data), language: 'en', manualFill: false };
}
