/**
 * The official PDFs V0800 and V0805: which file, which edition, and which
 * entry of forms.ts goes where.
 *
 * GAP (launch task 89): the two official German PDFs are not here yet. Put
 * both into src/assets/gpr/ and fill OFFICIAL_FORMS below with file name,
 * sha256 and field map; nothing else has to change. The test "the official
 * forms" then reads the edition in both files. Until both are there, the
 * client confirms the answers without a signature on a form, and staff copy
 * the German answers.
 */

import fs from 'fs';
import path from 'path';
import { PDFDocument, StandardFonts, type PDFFont } from 'pdf-lib';
import {
  finalizeForm,
  formatDateDe,
  selectButton,
  setTextField,
  tick,
} from '../drv-pack/acroform';
import { toPdfText } from '../../utils/pdf-text';
import { logger } from '../../utils/logger';
import type { Entry, FormContent } from './forms';
import {
  missingFields,
  pairOf,
  problemsOfPair,
  type OfficialForms,
} from './official-check';
import type { FormKind } from './questions';

/** A field of the PDF, or a place on a page of a flat one (pt, from below). */
export type Place =
  | { field: string }
  | { page: number; x: number; y: number; size?: number };

export interface FieldMap {
  /** By entry key; of the children 'child1.…' and 'child2.…'. */
  text: Record<string, Place>;
  /** By entry key, then by the stored answer. */
  choice: Record<
    string,
    Record<string, { field: string; value?: string } | Place>
  >;
  signature: { page: number; x: number; y: number; height: number };
  signatureDate: Place;
  /** V0800: the pages used again as a sheet for two more children. */
  childPages?: number[];
}

export interface FormTemplate {
  edition: string;
  pdf: Uint8Array;
  map: FieldMap;
}

/** The editions the handover names; the map is made for exactly these. */
export const EDITIONS: Record<FormKind, string> = {
  v0800: '45024',
  v0805: '19010',
};

export const OFFICIAL_FORMS: OfficialForms = {
  v0800: null, // GAP: { file: 'v0800-form.pdf', sha256: …, map: … }
  v0805: null, // GAP: { file: 'v0805-form.pdf', sha256: …, map: … }
};

function once<T>(make: () => T): () => T {
  let made: { value: T } | null = null;
  return () => (made ??= { value: make() }).value;
}

export interface TemplateSource {
  get(kind: FormKind): FormTemplate | null;
}

export function readForm(file: string): Uint8Array {
  // As drv-pack/assets.ts: next to the bundle, else in the sources.
  const bundled = path.join(__dirname, 'assets', 'gpr', file);
  return new Uint8Array(
    fs.readFileSync(
      fs.existsSync(bundled)
        ? bundled
        : path.join(__dirname, '..', '..', 'assets', 'gpr', file)
    )
  );
}

/** Both forms or none. A wrong file is a fault of ours: named once. */
const official = once(() => {
  const { pair, problems } = pairOf(OFFICIAL_FORMS, EDITIONS, readForm);
  if (problems.length)
    logger.error('V0800 and V0805 are not used', { problems });
  return pair;
});

/** Replaced in tests. */
export const templates: TemplateSource = {
  get: (kind) => official()?.[kind] ?? null,
};

/** Before anything is put on them: the edition printed in both files. */
export const checkOfficialForms = once(async (): Promise<void> => {
  const problems = official()
    ? await problemsOfPair(OFFICIAL_FORMS, EDITIONS, readForm)
    : [];
  if (problems.length) throw new Error(problems.join('; '));
});

/** On the V0800; more children go on additional sheets. */
export const CHILDREN_PER_SHEET = 2;

const CHILD = /^child(\d+)\./;

/** The entries of the form itself and of each additional sheet. */
export function sheetsOf(content: FormContent): Entry[][] {
  const entries = content.entries.filter((e) => !e.noBox);
  if (content.kind !== 'v0800') return [entries];
  const sheets: Entry[][] = [[]];
  for (const e of entries) {
    const n = Number(CHILD.exec(e.key)?.[1] ?? 0);
    if (!n) {
      sheets[0].push(e);
      continue;
    }
    const sheet = Math.floor((n - 1) / CHILDREN_PER_SHEET);
    const place = ((n - 1) % CHILDREN_PER_SHEET) + 1;
    // Whose request it is, on every sheet.
    sheets[sheet] ??= entries.filter((x) =>
      /^applicant\.(lastName|firstName|vsnr|dateOfBirth)$/.test(x.key)
    );
    sheets[sheet].push({ ...e, key: e.key.replace(CHILD, `child${place}.`) });
  }
  return sheets;
}

/** Wrong file or edition: every mapped field has to be in the PDF. */
function checkFields(doc: PDFDocument, t: FormTemplate, kind: FormKind): void {
  const missing = missingFields(doc, t.map);
  if (missing.length)
    throw new Error(
      `${kind.toUpperCase()}: the file is not the mapped edition ${t.edition}. Fields not found: ${missing.join(', ')}`
    );
}

export interface FilledForm {
  pdf: Uint8Array;
  /** Entries the PDF has no place for: staff add them by hand. */
  notPlaced: string[];
}

/** `signature` null: the preview, with an empty line. */
export async function fillForm(
  t: FormTemplate,
  content: FormContent,
  signature: { png: Uint8Array; date: Date } | null
): Promise<FilledForm> {
  const notPlaced: string[] = [];
  const out = await PDFDocument.create();
  const sheets = sheetsOf(content);
  for (const [i, entries] of sheets.entries()) {
    const doc = await PDFDocument.load(t.pdf);
    checkFields(doc, t, content.kind);
    const form = doc.getForm();
    const font: PDFFont = await doc.embedFont(StandardFonts.Helvetica);
    const write = (p: Place, value: string) => {
      if ('field' in p) setTextField(form, p.field, value);
      else
        doc.getPages()[p.page].drawText(toPdfText(value), {
          x: p.x,
          y: p.y,
          size: p.size ?? 9,
          font,
        });
    };
    for (const e of entries) {
      const choice = t.map.choice[e.key]?.[e.raw];
      const place = t.map.text[e.key];
      try {
        if (choice && 'field' in choice) {
          const value = 'value' in choice ? choice.value : undefined;
          if (value) selectButton(form, choice.field, value);
          else tick(form, choice.field);
        } else if (choice) write(choice, 'X');
        else if (place) write(place, e.valueDe);
        else notPlaced.push(e.key);
      } catch {
        // Too long for its field, for example.
        notPlaced.push(e.key);
      }
    }
    if (signature && i === 0) {
      const image = await doc.embedPng(signature.png);
      const { page, x, y, height } = t.map.signature;
      doc.getPages()[page].drawImage(image, {
        x,
        y,
        height,
        width: image.width * (height / image.height),
      });
      write(t.map.signatureDate, formatDateDe(signature.date));
    }
    await finalizeForm(doc);
    if (i > 0 && !t.map.childPages?.length)
      throw new Error('V0800: the pages for more children are not mapped');
    const pages = await out.copyPages(
      doc,
      i ? t.map.childPages! : doc.getPageIndices()
    );
    pages.forEach((p) => out.addPage(p));
  }
  return { pdf: await out.save(), notPlaced };
}
