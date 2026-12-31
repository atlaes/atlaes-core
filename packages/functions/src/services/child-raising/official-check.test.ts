/**
 * Which files are taken as V0800 and V0805 (launch task 89): the edition
 * printed on every page, the checked file, and both forms or none.
 */

import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  pairOf,
  printedOn,
  problemsOfFile,
  problemsOfPair,
  type OfficialForm,
} from './official-check';
import {
  checkOfficialForms,
  EDITIONS,
  OFFICIAL_FORMS,
  readForm,
  type FieldMap,
} from './official-forms';

const MAP: FieldMap = {
  text: { 'applicant.lastName': { field: 'name' } },
  choice: { 'applicant.role': { mother: { field: 'name' } } },
  signature: { page: 0, x: 20, y: 80, height: 20 },
  signatureDate: { field: 'name' },
  childPages: [1],
};
/** Two pages with form number and edition, as the office prints them. */
async function pdf(...pages: string[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  pages.forEach((text, i) => {
    const page = doc.addPage([400, 400]);
    page.drawText(text, { x: 20, y: 380, size: 8, font });
    if (!i)
      doc
        .getForm()
        .createTextField('name')
        .addToPage(page, { x: 20, y: 300, width: 200, height: 20 });
  });
  return doc.save();
}
const V0800 = 'V0800-00 Version 45024-AGDR';
const V0805 = 'V0805-00 Version 19010-AGDR';
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

describe('one file', () => {
  const check = async (...pages: string[]) =>
    problemsOfFile('v0800', {
      edition: '45024',
      pdf: await pdf(...pages),
      map: MAP,
    });
  it('is taken with the edition on every page', async () => {
    expect(await check(V0800, V0800)).toEqual([]);
  });
  it.each([
    ['another edition with the same fields', 'V0800-00 Version 45018-AGDR'],
    ['a longer number', 'V0800-00 Version 450241-AGDR'],
    ['another form that names this one', `${V0805} see V0800 Version 45024`],
    ['no edition at all', 'V0800-00'],
  ])('%s is not', async (_, text) => {
    expect(await check(V0800, text)).toEqual([
      'V0800: edition 45024 is not printed on page 2',
    ]);
  });
  it('nor with fields or pages the map does not fit', async () => {
    const problems = await problemsOfFile('v0800', {
      edition: '45024',
      pdf: await pdf(V0800),
      map: { ...MAP, signatureDate: { field: 'date' } },
    });
    expect(problems).toEqual([
      'V0800: fields not found: date',
      'V0800: the map names a page the file does not have',
    ]);
    expect(
      await problemsOfFile('v0805', {
        edition: '19010',
        pdf: new Uint8Array([1, 2]),
        map: MAP,
      })
    ).toEqual(['V0805: the file is not a PDF that can be read']);
  });

  it('reads what the office really prints', async () => {
    // Two of its forms that are here already.
    for (const [file, kind, edition] of [
      ['v0901-form.pdf', 'V0901-00', '20021'],
      ['a1310-form.pdf', 'A1310-00', '08008'],
    ]) {
      const doc = await PDFDocument.load(
        readFileSync(`src/assets/gpr/${file}`)
      );
      for (const page of doc.getPages()) {
        expect(printedOn(page)).toContain(kind);
        expect(printedOn(page)).toContain(`Version${edition}`);
      }
    }
  });
});

describe('the pair', () => {
  let files: Record<string, Uint8Array>;
  const read = (name: string) => {
    if (!files[name]) throw new Error('ENOENT');
    return files[name];
  };
  const form = (file: string, more: Partial<OfficialForm> = {}) => ({
    file,
    sha256: sha(files[file] ?? new Uint8Array()),
    map: MAP,
    ...more,
  });
  beforeAll(async () => {
    files = {
      a: await pdf(V0800, V0800),
      b: await pdf(V0805, V0805),
      old: await pdf('V0805-00 Version 12009-AGDR', V0805),
    };
  });

  it('both, or none', async () => {
    const both = { v0800: form('a'), v0805: form('b') };
    expect(pairOf(both, EDITIONS, read).pair).toMatchObject({
      v0800: { edition: '45024' },
      v0805: { edition: '19010' },
    });
    expect(await problemsOfPair(both, EDITIONS, read)).toEqual([]);
    for (const [forms, says] of [
      [{ v0800: form('a'), v0805: null }, /V0805 is missing/],
      [{ v0800: null, v0805: form('b') }, /V0800 is missing/],
      [{ ...both, v0805: form('gone') }, /not found/],
      [{ ...both, v0805: form('b', { sha256: 'x' }) }, /not the checked file/],
      [
        { ...both, v0805: form('b', { map: { ...MAP, text: {} } }) },
        /map is empty/,
      ],
    ] as const) {
      const { pair, problems } = pairOf(forms, EDITIONS, read);
      expect(pair).toBeNull();
      expect(problems.join()).toMatch(says);
    }
  });

  it('is refused where one of the two is another edition', async () => {
    expect(
      await problemsOfPair(
        { v0800: form('a'), v0805: form('old') },
        EDITIONS,
        read
      )
    ).toEqual(['V0805: edition 19010 is not printed on page 1']);
  });
});

// Fails the day a wrong file is put in.
it('the official forms of this version are right, or not there', async () => {
  expect(await problemsOfPair(OFFICIAL_FORMS, EDITIONS, readForm)).toEqual([]);
  await expect(checkOfficialForms()).resolves.toBeUndefined();
});
