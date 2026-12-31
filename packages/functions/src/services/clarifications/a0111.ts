/**
 * The pension office's form A0111 (Kontenklärung), filled from the same
 * answers as the German reply. The PDF and its field names are data
 * (./a0111-template.ts); this file knows none of them. An answer the client
 * does not know is left empty and named, never filled in as "no".
 */

import { createHash } from 'crypto';
import { PDFCheckBox, PDFDocument, PDFTextField, StandardFonts } from 'pdf-lib';
import { toPdfText } from '../../utils/pdf-text';
import { finalizeForm, selectButton, setTextField } from '../drv-pack/acroform';
import { A0111_TEMPLATE } from './a0111-template';
import type { Activity } from './rules';
import { activityDe, dateDe } from './texts';

/** What the form asks besides the periods. */
export const A0111_QUESTIONS = {
  priorRefund:
    'Have you ever received a refund of German pension contributions?',
  internationalOrganisation:
    'Have you ever worked for an international organisation (for example the UN or the EU)?',
  foreignInsurance:
    'Were you ever covered by a state pension insurance outside Germany?',
  education:
    'Did you attend school, university or vocational training after your 17th birthday?',
  illnessMaternity:
    'Were there times when you could not work because of illness, pregnancy or maternity?',
  parenting: 'Did you raise a child in Germany?',
} as const;
export type A0111Question = keyof typeof A0111_QUESTIONS;
/** Headings on the extra page. Draft. */
const QUESTIONS_DE: Record<A0111Question, string> = {
  priorRefund: 'Frühere Beitragserstattung',
  internationalOrganisation: 'Tätigkeit bei einer internationalen Organisation',
  foreignInsurance: 'Versicherung im Ausland',
  education: 'Schule, Studium oder Berufsausbildung',
  illnessMaternity: 'Krankheit, Schwangerschaft oder Mutterschaft',
  parenting: 'Kindererziehung',
};
export const QUESTION_KEYS = Object.keys(A0111_QUESTIONS) as A0111Question[];
export type A0111Choice = 'yes' | 'no' | 'unknown';
export type A0111Answers = Partial<
  Record<A0111Question, { answer: A0111Choice; details: string | null }>
>;

export function questionsProblem(answers: A0111Answers): string | null {
  const open = QUESTION_KEYS.find((k) => !answers[k]?.answer);
  return open
    ? `Please answer: ${A0111_QUESTIONS[open]} You can choose “I don't know”.`
    : null;
}

/** Staff look at it; no form V0800 is opened by it. */
export const parentingToReview = (answers: A0111Answers): boolean =>
  answers.parenting?.answer === 'yes';

const PERSON = [
  'vsnr',
  'lastName',
  'firstName',
  'birthName',
  'dateOfBirth',
  'placeOfBirth',
  'nationality',
  'street',
  'postalCode',
  'city',
  'country',
  'officeReference',
] as const;
type PersonField = (typeof PERSON)[number];

export interface A0111Values {
  person: Partial<Record<PersonField, string>>;
  /** Without those the client does not know. */
  answers: Partial<Record<A0111Question, 'yes' | 'no'>>;
  details: Partial<Record<A0111Question, string>>;
  /** German contribution periods, as the client confirmed or corrected. */
  record: string[];
  rows: { from: string; to: string; what: string }[];
}

export interface A0111Template {
  /** As printed on the form; stored with each version. */
  edition: string;
  load: () => Uint8Array | Promise<Uint8Array>;
  fields: {
    text: Partial<Record<PersonField, string>>;
    /** One field with a label each for yes and no. */
    choice: Record<A0111Question, { field: string; yes: string; no: string }>;
    details: Partial<Record<A0111Question, string>>;
    /** The periods of the insurance record, one per line. */
    record?: string;
    /** The table of other periods; more go on an extra page. */
    rows: { from: string; to: string; what: string }[];
    /** Day of the signature. */
    signedOn: string;
    signature: {
      /** From 0. */
      page: number;
      x: number;
      y: number;
      width: number;
      height: number;
    };
  };
}

/** Replaced by the tests, which bring a small PDF of their own. */
export const a0111 = { template: A0111_TEMPLATE as A0111Template | null };
export const a0111Available = (): boolean => a0111.template !== null;

/** What a template names that the PDF does not have. */
export async function templateProblems(t: A0111Template): Promise<string[]> {
  const doc = await PDFDocument.load(await t.load());
  const form = doc.getForm();
  const problems: string[] = [];
  const has = (
    name: string,
    type: typeof PDFTextField | typeof PDFCheckBox
  ) => {
    const field = form.getFieldMaybe(name);
    if (!(field instanceof type)) problems.push(`Field "${name}" is missing`);
  };
  const { fields: f } = t;
  for (const name of [
    ...Object.values(f.text),
    ...Object.values(f.details),
    ...(f.record ? [f.record] : []),
    ...f.rows.flatMap((r) => [r.from, r.to, r.what]),
    f.signedOn,
  ])
    has(name, PDFTextField);
  for (const c of Object.values(f.choice)) has(c.field, PDFCheckBox);
  if (f.signature.page >= doc.getPageCount())
    problems.push('The page of the signature does not exist');
  return problems;
}

type Text = string | null | undefined;
export function a0111Values(input: {
  person: Partial<Record<PersonField, Text>>;
  answers: A0111Answers;
  record: { from: string; to: string }[];
  activities: Activity[];
}): A0111Values {
  const { answers } = input;
  return {
    person: Object.fromEntries(
      PERSON.flatMap((k) => {
        const v = input.person[k]?.trim();
        return v ? [[k, v]] : [];
      })
    ),
    answers: Object.fromEntries(
      QUESTION_KEYS.flatMap((k) => {
        const a = answers[k]?.answer;
        return a === 'yes' || a === 'no' ? [[k, a]] : [];
      })
    ),
    details: Object.fromEntries(
      QUESTION_KEYS.flatMap((k) => {
        const d = answers[k]?.details?.trim();
        return d ? [[k, d]] : [];
      })
    ),
    record: input.record.map((r) => `${dateDe(r.from)} – ${dateDe(r.to)}`),
    rows: [...input.activities]
      .sort((a, b) => a.from.localeCompare(b.from))
      .map((a) => ({
        from: dateDe(a.from),
        to: a.to ? dateDe(a.to) : '',
        // Without the client's English words, which staff translate.
        what: activityDe({ ...a, notes: null }).replace(/^– [^:]*: /, ''),
      })),
  };
}

/** Names the content of a version: another answer is another version. */
export const contentKeyOf = (edition: string, v: A0111Values): string =>
  createHash('sha256')
    .update(JSON.stringify([edition, v]))
    .digest('hex');

export async function fillA0111(
  t: A0111Template,
  v: A0111Values,
  signed: { png: Uint8Array; on: string } | null
): Promise<Uint8Array> {
  const problems = await templateProblems(t);
  if (problems.length)
    throw new Error(`The A0111 template does not fit: ${problems.join('; ')}`);
  const doc = await PDFDocument.load(await t.load());
  const form = doc.getForm();
  const { fields: f } = t;
  for (const [key, name] of Object.entries(f.text))
    setTextField(form, name, v.person[key as PersonField]);
  for (const key of QUESTION_KEYS) {
    const answer = v.answers[key];
    if (answer) selectButton(form, f.choice[key].field, f.choice[key][answer]);
    const name = f.details[key];
    if (name) setTextField(form, name, v.details[key]);
  }
  if (f.record) setTextField(form, f.record, v.record.join('\n'));
  f.rows.forEach((row, i) => {
    const r = v.rows[i];
    if (!r) return;
    setTextField(form, row.from, r.from);
    setTextField(form, row.to, r.to);
    setTextField(form, row.what, r.what);
  });
  if (signed) setTextField(form, f.signedOn, dateDe(signed.on));
  await finalizeForm(doc);
  if (signed) {
    const png = await doc.embedPng(signed.png);
    const s = f.signature;
    const scale = Math.min(s.width / png.width, s.height / png.height);
    doc.getPage(s.page).drawImage(png, {
      x: s.x,
      y: s.y,
      width: png.width * scale,
      height: png.height * scale,
    });
  }
  const extra = [
    ...(f.record ? [] : v.record.map((r) => `Beitragszeit ${r}`)),
    ...v.rows
      .slice(f.rows.length)
      .map((r) => `${r.from} – ${r.to || 'Ende nicht bekannt'}: ${r.what}`),
    ...QUESTION_KEYS.flatMap((k) =>
      v.details[k] && !f.details[k]
        ? [`${QUESTIONS_DE[k]}: ${v.details[k]}`]
        : []
    ),
  ];
  if (extra.length) await addSheet(doc, v, extra);
  return doc.save();
}

/** What did not fit on the form, on plain pages behind it. */
async function addSheet(
  doc: PDFDocument,
  v: A0111Values,
  lines: string[]
): Promise<void> {
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const [width, height, margin, size] = [595, 842, 56, 10];
  let page = doc.addPage([width, height]);
  let y = height - margin;
  const write = (line: string) => {
    let rest = toPdfText(line).split(' ');
    while (rest.length) {
      let n = rest.length;
      while (
        n > 1 &&
        font.widthOfTextAtSize(rest.slice(0, n).join(' '), size) >
          width - 2 * margin
      )
        n--;
      if (y < margin) {
        page = doc.addPage([width, height]);
        y = height - margin;
      }
      page.drawText(rest.slice(0, n).join(' '), { x: margin, y, size, font });
      y -= size * 1.5;
      rest = rest.slice(n);
    }
    y -= size / 2;
  };
  write(
    `Anlage zum Vordruck A0111${v.person.vsnr ? `, Versicherungsnummer ${v.person.vsnr}` : ''}`
  );
  lines.forEach(write);
}
