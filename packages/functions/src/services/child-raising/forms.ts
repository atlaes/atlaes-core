/**
 * What each form of the package says: one V0800 and one V0805 per child
 * that needs it. The same entries are the client's English summary, the
 * German text staff copy into the portal, and what is printed on the PDF.
 * Pure.
 */

import { createHash } from 'crypto';
import { countryIso, countryNameDe } from '../law-firm-pack';
import {
  branches,
  childName,
  rowsOf,
  sectionsOf,
  visible,
  type Answers,
  type Row,
  type Section,
  type Values,
} from './engine';
import {
  CHILD_DE,
  FORM_TITLES_DE,
  KNOWN_FIELDS,
  SECTIONS,
  UNKNOWN,
  UNKNOWN_DE,
  UNKNOWN_EN,
  type Field,
  type FormKind,
  type KnownField,
} from './questions';
import type { SupplementReason } from './supplements';

export type Applicant = Record<KnownField, string | null>;

export interface Entry {
  /** 'applicant.lastName', 'child1.birthDate', 'residence.periods.2.from' */
  key: string;
  section: string;
  sectionDe: string;
  label: string;
  de: string;
  /** As stored: for the choices of the PDF and to compare versions. */
  raw: string;
  value: string;
  valueDe: string;
  /** Written by the client in their own words: check the language. */
  own?: true;
}

/** V0800 § 11.3 or V0805 § 4.4 on this form. */
export type ParentConfirmation = 'none' | 'signs' | 'reason';

export interface FormContent {
  /** 'v0800' or 'v0805:<child key>' */
  formKey: string;
  kind: FormKind;
  childKey: string | null;
  childName: string | null;
  /** Of a V0805. */
  reasons: SupplementReason[];
  parent: ParentConfirmation;
  entries: Entry[];
}

const MONTHS =
  'January February March April May June July August September October November December'.split(
    ' '
  );
/** 2003, 2003-05 or 2003-05-12, no more exact than it is. */
export function dateEn(v: string): string {
  const [y, m, d] = v.split('-');
  return [d && String(Number(d)), m && MONTHS[Number(m) - 1], y]
    .filter(Boolean)
    .join(' ');
}
export const dateDe = (v: string): string => v.split('-').reverse().join('.');

/** Claims hold codes, the client writes names. */
const countryEn = (v: string): string =>
  /^[A-Z]{2}$/.test(v)
    ? (new Intl.DisplayNames(['en'], { type: 'region' }).of(v) ?? v)
    : v;

export function shown(
  f: Field,
  raw: string
): Pick<Entry, 'value' | 'valueDe' | 'own'> {
  if (raw === UNKNOWN) return { value: UNKNOWN_EN, valueDe: UNKNOWN_DE };
  const option = f.options?.find((x) => x.value === raw);
  if (option) return { value: option.label, valueDe: option.de };
  if (f.type === 'date') return { value: dateEn(raw), valueDe: dateDe(raw) };
  if (f.type === 'country' && countryIso(raw))
    return { value: countryEn(raw), valueDe: countryNameDe(raw) ?? raw };
  // A country we do not know is in the client's words too.
  return {
    value: raw,
    valueDe: raw,
    ...(f.words || f.type === 'long' || f.type === 'country'
      ? { own: true as const }
      : {}),
  };
}

type Heading = Pick<Entry, 'section' | 'sectionDe'>;

/** Every answer of these fields that is asked and given. */
function entriesOf(
  fields: readonly Field[],
  values: Values | Row,
  key: string,
  heading: Heading,
  nr = ''
): Entry[] {
  return visible(fields, values).flatMap((f): Entry[] => {
    const v = values[f.key];
    if (f.type === 'list')
      return (Array.isArray(v) ? v : []).flatMap((row, i) =>
        entriesOf(
          f.fields!,
          row,
          `${key}.${f.key}.${i + 1}`,
          {
            section: `${heading.section}: ${f.label}`,
            sectionDe: `${heading.sectionDe}: ${f.de}`,
          },
          ` ${i + 1}`
        )
      );
    if (typeof v !== 'string' || !v) return [];
    return [
      {
        key: `${key}.${f.key}`,
        ...heading,
        label: f.label + (nr && ` (${nr.trim()})`),
        de: f.de + (nr && ` (${nr.trim()})`),
        raw: v,
        ...shown(f, v),
      },
    ];
  });
}

function applicantEntries(applicant: Applicant): Entry[] {
  const heading = {
    section: SECTIONS.applicant.title,
    sectionDe: SECTIONS.applicant.de,
  };
  return KNOWN_FIELDS.flatMap(([key, label, de]): Entry[] => {
    const raw = (applicant[key] ?? '').trim();
    if (!raw) return [];
    const type =
      key === 'dateOfBirth'
        ? 'date'
        : key === 'nationality' || key === 'currentCountry'
          ? 'country'
          : 'text';
    return [
      {
        key: `applicant.${key}`,
        ...heading,
        label,
        de,
        raw,
        ...shown({ key, label, de, type }, raw),
      },
    ];
  });
}

/** For staff only: not part of any form. */
const INTERNAL = ['dataConfirmed', 'dataCorrection'];

const parentOf = (a: Answers, sections: Section[], id: string) => {
  if (!sections.some((s) => s.id === id)) return 'none' as const;
  return a.sections[id]?.canSign === 'yes'
    ? ('signs' as const)
    : ('reason' as const);
};

/** All forms of the package as the answers are now. */
export function formsOf(a: Answers, applicant: Applicant): FormContent[] {
  const sections = sectionsOf(a);
  const { supplements } = branches(a);
  const known = applicantEntries(applicant);
  const of = (s: Section, key: string, heading?: Heading): Entry[] =>
    entriesOf(
      s.fields.filter((f) => !INTERNAL.includes(f.key)),
      a.sections[s.id] ?? {},
      key,
      heading ?? {
        section: SECTIONS[s.kind].title,
        sectionDe: `${SECTIONS[s.kind].part} ${SECTIONS[s.kind].de}`,
      }
    );
  const child = (key: string, n: number) => {
    const s = sections.find((x) => x.id === `child:${key}`)!;
    return of(s, `child${n}`, {
      section: childName(a, key),
      sectionDe: `${SECTIONS.child.part} ${CHILD_DE} ${n}`,
    });
  };

  const v0800: FormContent = {
    formKey: 'v0800',
    kind: 'v0800',
    childKey: null,
    childName: null,
    reasons: [],
    parent: parentOf(a, sections, 'confirmation'),
    entries: [
      ...known,
      ...sections
        .filter((s) => s.kind === 'applicant')
        .flatMap((s) => of(s, s.kind)),
      ...a.children.flatMap((key, i) => child(key, i + 1)),
      ...sections
        .filter((s) => !s.childKey && s.kind !== 'applicant')
        .flatMap((s) => of(s, s.kind)),
    ],
  };
  return [
    v0800,
    ...supplements.map(({ childKey, reasons }): FormContent => {
      const own = sections.filter((s) => s.childKey === childKey);
      const role = sections.filter((s) => s.kind === 'applicant');
      const other = sections.filter((s) => s.kind === 'carers');
      return {
        formKey: `v0805:${childKey}`,
        kind: 'v0805',
        childKey,
        childName: childName(a, childKey),
        reasons,
        parent: parentOf(a, sections, `child_confirmation:${childKey}`),
        entries: [
          ...known,
          ...role
            .flatMap((s) => of(s, s.kind))
            .filter((e) => e.key === 'applicant.role'),
          ...child(childKey, 1),
          ...own
            .filter((s) => s.kind !== 'child')
            .flatMap((s) => of(s, s.kind)),
          // Who the other parent is, not what was declared for the V0800.
          ...other
            .flatMap((s) => of(s, s.kind))
            .filter((e) =>
              /^carers\.(name|formerNames|birthDate|vsnr|address)$/.test(e.key)
            ),
        ],
      };
    }),
  ];
}

/**
 * Names what the client authorises, without saying it. `printed`: a German
 * PDF is signed, so its German wording counts too.
 */
export const contentHash = (f: FormContent, printed = false): string =>
  createHash('sha256')
    .update(
      JSON.stringify([
        f.formKey,
        f.parent,
        f.entries.map((e) =>
          printed ? [e.key, e.raw, e.valueDe] : [e.key, e.raw]
        ),
      ])
    )
    .digest('hex');

/**
 * With the German staff gave for the client's own words. Kept by those
 * words: a changed answer has no translation any more.
 */
export const inGerman = (f: FormContent, wording: Row): FormContent => ({
  ...f,
  entries: f.entries.map((e) =>
    e.own && Object.hasOwn(wording, e.raw)
      ? { ...e, valueDe: wording[e.raw] }
      : e
  ),
});

/** The client's own words that nobody has given or checked in German. */
export const untranslated = (forms: FormContent[], wording: Row): Entry[] => {
  const open = forms
    .flatMap((f) => f.entries)
    .filter((e) => e.own && !Object.hasOwn(wording, e.raw));
  return open.filter((e, i) => open.findIndex((x) => x.raw === e.raw) === i);
};

/** The German text of a form, to copy into the portal of the office. */
export function germanText(f: FormContent): string {
  const lines: string[] = [
    FORM_TITLES_DE[f.kind] + (f.childName ? ` (${f.childName})` : ''),
  ];
  let heading = '';
  for (const e of f.entries) {
    if (e.sectionDe !== heading) {
      heading = e.sectionDe;
      lines.push('', heading);
    }
    lines.push(`${e.de}: ${e.valueDe}`);
  }
  return lines.join('\n');
}

/** For staff: what a person should look at before it is accepted. */
export function toReview(a: Answers): string[] {
  const out = [...branches(a).review];
  const you = a.sections.applicant ?? {};
  if (you.dataConfirmed === 'no')
    out.push(
      `§ 1: the client says our details are not correct: ${you.dataCorrection}`
    );
  const unknown = sectionsOf(a).flatMap((s) => {
    const values = a.sections[s.id] ?? {};
    return visible(s.fields, values).flatMap((f) => {
      const where = `${SECTIONS[s.kind].part}${s.childKey ? `, ${childName(a, s.childKey)}` : ''}`;
      if (f.type === 'list')
        return rowsOf(a, s.id, f.key).flatMap((row, i) =>
          visible(f.fields!, row)
            .filter((x) => row[x.key] === UNKNOWN)
            .map((x) => `${where}: ${f.label} ${i + 1}, ${x.label}`)
        );
      return values[f.key] === UNKNOWN ? [`${where}: ${f.label}`] : [];
    });
  });
  return [...out, ...unknown.map((u) => `Not known (§ ${u})`)];
}
