/**
 * Whether the files put in as V0800 and V0805 really are the editions their
 * field maps were made for. Both together or neither: the client never signs
 * one official form and confirms the other without it.
 *
 * The office prints form number and edition on every page ("V0901-00 …
 * Version 20021-ENG"); that is read here, and the hash fixes the very file
 * that was checked.
 */

import { createHash } from 'crypto';
import {
  decodePDFRawStream,
  PDFArray,
  PDFDocument,
  PDFRawStream,
  type PDFPage,
} from 'pdf-lib';
import type { FieldMap, FormTemplate } from './official-forms';
import type { FormKind } from './questions';

export interface OfficialForm {
  file: string;
  /** sha256 of the file, in hex. */
  sha256: string;
  map: FieldMap;
}
export type OfficialForms = Record<FormKind, OfficialForm | null>;
export type Pair = Record<FormKind, FormTemplate>;

const KINDS: FormKind[] = ['v0800', 'v0805'];
const NAMES: Record<FormKind, string> = { v0800: 'V0800', v0805: 'V0805' };

/** What is printed on a page, without spaces: forms space single letters. */
export function printedOn(page: PDFPage): string {
  const contents = page.node.Contents();
  const streams =
    contents instanceof PDFArray
      ? contents.asArray().map((ref) => page.doc.context.lookup(ref))
      : [contents];
  const code = streams
    .map((s) =>
      s instanceof PDFRawStream
        ? Buffer.from(decodePDFRawStream(s).decode()).toString('latin1')
        : ''
    )
    .join('\n');
  return [...code.matchAll(/\(((?:[^()\\]|\\.)*)\)|<([0-9a-f]{2,})>/gi)]
    .map(([, text, hex]) =>
      hex ? Buffer.from(hex, 'hex').toString('latin1') : text
    )
    .join('')
    .replace(/\s/g, '');
}

const isMapped = (m: FieldMap): boolean =>
  Object.keys(m.text).length > 0 && Object.keys(m.choice).length > 0;

const fieldsOf = (m: FieldMap): string[] => [
  ...new Set(
    [
      ...Object.values(m.text),
      ...Object.values(m.choice).flatMap((c) => Object.values(c)),
      m.signatureDate,
    ].flatMap((p) => ('field' in p ? [p.field] : []))
  ),
];

/** Every mapped field that is not in the PDF. */
export function missingFields(doc: PDFDocument, map: FieldMap): string[] {
  const there = new Set(
    doc
      .getForm()
      .getFields()
      .map((f) => f.getName())
  );
  return fieldsOf(map).filter((f) => !there.has(f));
}

/** What is wrong with one file; empty: it is the edition of the map. */
export async function problemsOfFile(
  kind: FormKind,
  t: FormTemplate
): Promise<string[]> {
  const name = NAMES[kind];
  if (!isMapped(t.map)) return [`${name}: the field map is empty`];
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(t.pdf, { updateMetadata: false });
  } catch {
    return [`${name}: the file is not a PDF that can be read`];
  }
  const out: string[] = [];
  const edition = new RegExp(`Version${t.edition}(?!\\d)`);
  const wrong = doc.getPages().flatMap((page, i) => {
    const printed = printedOn(page);
    // Other forms are named in the text; this is the number of the page.
    const isForm = new RegExp(`${name}-\\d{2}`).test(printed);
    return isForm && edition.test(printed) ? [] : [i + 1];
  });
  if (wrong.length)
    out.push(
      `${name}: edition ${t.edition} is not printed on page ${wrong.join(', ')}`
    );
  const missing = missingFields(doc, t.map);
  if (missing.length)
    out.push(`${name}: fields not found: ${missing.join(', ')}`);
  const pages = [
    t.map.signature.page,
    ...(t.map.childPages ?? []),
    ...[...Object.values(t.map.text), t.map.signatureDate].flatMap((p) =>
      'page' in p ? [p.page] : []
    ),
  ];
  if (pages.some((p) => p >= doc.getPageCount()))
    out.push(`${name}: the map names a page the file does not have`);
  if (kind === 'v0800' && !t.map.childPages?.length)
    out.push(`${name}: the pages for more children are not mapped`);
  return out;
}

/**
 * Both files with their maps, or null with the reasons. Without a word where
 * neither is there yet.
 */
export function pairOf(
  forms: OfficialForms,
  editions: Record<FormKind, string>,
  read: (file: string) => Uint8Array
): { pair: Pair | null; problems: string[] } {
  if (KINDS.every((k) => !forms[k])) return { pair: null, problems: [] };
  const problems: string[] = [];
  const pair = {} as Pair;
  for (const kind of KINDS) {
    const form = forms[kind];
    if (!form) {
      problems.push(`${NAMES[kind]} is missing: both forms are used together`);
      continue;
    }
    if (!isMapped(form.map))
      problems.push(`${NAMES[kind]}: the field map is empty`);
    let pdf: Uint8Array;
    try {
      pdf = read(form.file);
    } catch {
      problems.push(`${NAMES[kind]}: ${form.file} was not found`);
      continue;
    }
    if (createHash('sha256').update(pdf).digest('hex') !== form.sha256)
      problems.push(`${NAMES[kind]}: ${form.file} is not the checked file`);
    pair[kind] = { edition: editions[kind], pdf, map: form.map };
  }
  return { pair: problems.length ? null : pair, problems };
}

/** The same, and what the files themselves say. */
export async function problemsOfPair(
  forms: OfficialForms,
  editions: Record<FormKind, string>,
  read: (file: string) => Uint8Array
): Promise<string[]> {
  const { pair, problems } = pairOf(forms, editions, read);
  if (!pair) return problems;
  return (
    await Promise.all(KINDS.map((k) => problemsOfFile(k, pair[k])))
  ).flat();
}
