/**
 * What each form of the package says: one V0800 and one V0805 per child
 * that needs it. The same entries are the client's English summary, the
 * German text staff copy into the portal, and what is printed on the PDF.
 * Pure.
 */

import { createHash } from 'crypto';
import { countryIso, countryNameDe } from '../law-firm-pack';
import { isGermany, settledBy, type Settled } from './conditions';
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
  EXTRA_DE,
  FORM_TITLES_DE,
  KNOWN_FIELDS,
  PARTS_DE,
  STAFF_NOTES,
  REFUSED_811,
  SECTIONS,
  SEX,
  STATEMENT_111,
  UNKNOWN,
  UNKNOWN_DE,
  UNKNOWN_EN,
  type Field,
  type FormKind,
  type KnownField,
  type Option,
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
  /** Made from other answers, for the official form only. */
  derived?: true;
  /** No box of the official form fits: nothing to copy. */
  noBox?: true;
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
): Pick<Entry, 'value' | 'valueDe' | 'own' | 'noBox'> {
  if (raw === UNKNOWN) return { value: UNKNOWN_EN, valueDe: UNKNOWN_DE };
  const option = [...(f.options ?? []), ...(f.was ?? [])].find(
    (x) => x.value === raw
  );
  if (option)
    return {
      value: option.label,
      valueDe: option.de,
      ...(option.noBox ? { noBox: true as const } : {}),
    };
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

/** How the German headings and questions of a form are numbered. */
interface Numbering {
  /** For an official number, or the number of the section without one. */
  heading: (nr?: string) => string;
  /** The V0805 has other numbers than these. */
  numbers: boolean;
}

/** '6.2.1' → '6 Angaben bei Erziehung außerhalb Deutschlands' */
const partDe = (nr: string): string => {
  const top = nr.split('.')[0];
  return `${top} ${PARTS_DE[top]}`;
};
const numbered = (nr: string | undefined, de: string) =>
  nr ? `${nr} ${de}` : de;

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
    if (typeof v !== 'string' || !v || f.type === 'list') return [];
    return [
      {
        key: `${key}.${f.key}`,
        ...heading,
        label: f.label + (nr && ` (${nr.trim()})`),
        de: numbered(f.nr, f.de) + (nr && ` (${nr.trim()})`),
        raw: v,
        ...shown(f, v),
      },
    ];
  });
}

/** The same of a whole part; what the form does not ask comes last. */
function partEntries(
  fields: readonly Field[],
  values: Values,
  key: string,
  section: string,
  { heading, numbers }: Numbering
): Entry[] {
  const plain = (f: Field): Field => ({
    ...f,
    nr: numbers ? f.nr : undefined,
    fields: f.fields?.map(plain),
  });
  const of = (f: Field): Entry[] => {
    const own = heading(f.nr) + (f.extra && numbers ? ` (${EXTRA_DE})` : '');
    const q = plain(f);
    if (f.type !== 'list')
      return entriesOf([q], values, key, { section, sectionDe: own });
    const rows = values[f.key];
    return (Array.isArray(rows) ? rows : []).flatMap((row, i) =>
      entriesOf(
        q.fields!,
        row,
        `${key}.${f.key}.${i + 1}`,
        {
          section: `${section}: ${f.label}`,
          sectionDe: q.nr ? `${q.nr} ${f.de}` : `${own}: ${f.de}`,
        },
        ` ${i + 1}`
      )
    );
  };
  // Conditions look at the whole part, not at one question.
  const asked = visible(fields, values).map((f) => ({ ...f, when: undefined }));
  return [
    ...asked.filter((f) => !f.extra || !numbers),
    ...asked.filter((f) => f.extra && numbers),
  ].flatMap(of);
}

/** What the claim knows, as it is shown to the client to confirm. */
export function knownEntries(applicant: Applicant): Entry[] {
  const heading = {
    section: SECTIONS.applicant.title,
    sectionDe: partDe('1'),
  };
  const inGermany = isGermany(applicant.currentCountry);
  return KNOWN_FIELDS.flatMap(([key, label, de]): Entry[] => {
    const raw = (applicant[key] ?? '').trim();
    // The form asks for it only from abroad.
    if (!raw || (key === 'germanCity' && inGermany)) return [];
    const type =
      key === 'dateOfBirth'
        ? 'date'
        : key === 'nationality' || key === 'currentCountry'
          ? 'country'
          : 'text';
    const options = key === 'sex' ? SEX : undefined;
    return [
      {
        key: `applicant.${key}`,
        ...heading,
        label,
        de,
        raw,
        ...shown({ key, label, de, type, options }, raw),
      },
    ];
  });
}

/** 11.1: which of the four answers of the form; null: not answered yet. */
function statement111(care: Values): string | null {
  const { arrangement, interrupted } = care;
  if (interrupted === 'yes') return 'interrupted';
  if (arrangement === 'mixed') return 'mixed';
  if (!arrangement || !interrupted) return null;
  return interrupted === 'no' && arrangement !== UNKNOWN
    ? String(arrangement)
    : UNKNOWN;
}

/** Answers of the official form that are made from ours. */
function derivedEntries(s: Section, values: Values): Entry[] {
  const entry = (
    key: string,
    nr: string,
    q: { label: string; de: string; options: readonly Option[] },
    raw: string | null
  ): Entry[] =>
    raw
      ? [
          {
            key: `${s.kind}.${key}`,
            section: SECTIONS[s.kind].title,
            sectionDe: partDe(nr),
            label: q.label,
            de: `${nr} ${q.de}`,
            raw,
            ...shown({ key, type: 'choice', ...q }, raw),
            derived: true,
          },
        ]
      : [];
  if (s.kind === 'care')
    return entry('statement', '11.1', STATEMENT_111, statement111(values));
  if (s.kind === 'resettler') {
    // Recognised: "bitte weiter bei Ziffer 9".
    const refused: Record<string, string> = {
      no: 'no',
      refused: 'yes',
      [UNKNOWN]: UNKNOWN,
    };
    const raw = refused[String(values.status ?? '')] ?? null;
    return entry('refused', '8.1.1', REFUSED_811, raw);
  }
  return [];
}

/** For staff only: not part of any form. */
const INTERNAL = ['dataConfirmed', 'dataCorrection'];

const parentOf = (a: Answers, sections: Section[], id: string) => {
  if (!sections.some((s) => s.id === id)) return 'none' as const;
  return a.sections[id]?.canSign === 'yes'
    ? ('signs' as const)
    : ('reason' as const);
};

/** Of the claim, and not part of the V0805 as we know it. */
const V0800_ONLY = ['applicant.sex', 'applicant.germanCity'];
const PARENT_113 = 'carers.';

/** All forms of the package as the answers are now. */
export function formsOf(a: Answers, applicant: Applicant): FormContent[] {
  const sections = sectionsOf(a, settledBy(applicant));
  const { supplements, confirmation113 } = branches(a);
  const known = knownEntries(applicant);
  /** 11.3 is not filled in where the other parent does not confirm there. */
  const fieldsOf = (s: Section): Field[] =>
    s.fields
      .filter((f) => !INTERNAL.includes(f.key))
      .map((f) =>
        s.kind === 'carers' && f.nr === '11.3' && !confirmation113
          ? { ...f, nr: undefined, extra: true as const }
          : f
      );
  const of = (s: Section): Entry[] => {
    const values = a.sections[s.id] ?? {};
    const { part, title } = SECTIONS[s.kind];
    const entries = partEntries(fieldsOf(s), values, s.kind, title, {
      heading: (nr) => partDe(nr ?? part),
      numbers: true,
    });
    const derived = derivedEntries(s, values);
    return s.kind === 'care'
      ? [...derived, ...entries]
      : [...entries, ...derived];
  };
  /** The numbers of the V0800 mean nothing on the V0805. */
  const of0805 = (s: Section): Entry[] => {
    const { part, title, de } = SECTIONS[s.kind];
    return partEntries(fieldsOf(s), a.sections[s.id] ?? {}, s.kind, title, {
      heading: () => (part.startsWith('V0805') ? `${part} ${de}` : de),
      numbers: false,
    });
  };
  const child = (key: string, n: number, numbers: boolean) => {
    const s = sections.find((x) => x.id === `child:${key}`)!;
    const de = `${CHILD_DE} ${n}`;
    return partEntries(
      s.fields,
      a.sections[s.id] ?? {},
      `child${n}`,
      childName(a, key),
      {
        heading: () => (numbers ? `${SECTIONS.child.part} ${de}` : de),
        numbers,
      }
    );
  };
  // The other parent's details belong to 11.3, before 12.
  const rest = sections
    .filter((s) => !s.childKey && s.kind !== 'applicant')
    .flatMap(of);
  const is113 = (e: Entry) =>
    e.key.startsWith(PARENT_113) && e.de.startsWith('11.3 ');
  const at = rest.findIndex((e) => e.key.startsWith('confirmation.'));
  const inOrder =
    at < 0
      ? rest
      : [
          ...rest.slice(0, at),
          ...rest.filter(is113),
          ...rest.slice(at).filter((e) => !is113(e)),
        ];

  const v0800: FormContent = {
    formKey: 'v0800',
    kind: 'v0800',
    childKey: null,
    childName: null,
    reasons: [],
    parent: parentOf(a, sections, 'confirmation'),
    entries: [
      ...known,
      ...sections.filter((s) => s.kind === 'applicant').flatMap(of),
      ...a.children.flatMap((key, i) => child(key, i + 1, true)),
      ...inOrder,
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
          ...known
            .filter((e) => !V0800_ONLY.includes(e.key))
            .map((e) => ({ ...e, sectionDe: SECTIONS.applicant.de })),
          ...role.flatMap(of0805).filter((e) => e.key === 'applicant.role'),
          ...child(childKey, 1, false),
          ...own.filter((s) => s.kind !== 'child').flatMap(of0805),
          // Who the other parent is, not what was declared for the V0800.
          ...other
            .flatMap(of0805)
            .filter((e) =>
              /^carers\.(name|birthName|formerNames|birthDate|vsnr|address)$/.test(
                e.key
              )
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
  for (const e of f.entries.filter((x) => !x.noBox)) {
    if (e.sectionDe !== heading) {
      heading = e.sectionDe;
      lines.push('', heading);
    }
    lines.push(`${e.de}: ${e.valueDe}`);
  }
  return lines.join('\n');
}

const shownText = (v: unknown): string =>
  typeof v === 'string' && v && v !== UNKNOWN ? `“${v}”` : UNKNOWN_EN;

/** For staff: what a person should look at before it is accepted. */
export function toReview(a: Answers, settled?: Settled): string[] {
  const out = [...branches(a).review];
  const you = a.sections.applicant ?? {};
  if (you.dataConfirmed === 'no')
    out.push(
      `§ 1: the client says our details are not correct: ${you.dataCorrection}`
    );
  const sections = sectionsOf(a, settled);
  for (const p of STAFF_NOTES) {
    const s = sections.find((x) => x.kind === p.section);
    const values = (s && a.sections[s.id]) ?? {};
    const asked = visible(s?.fields ?? [], values);
    if (asked.some((f) => f.key === p.field) && values[p.field] === p.is)
      out.push(p.note + (p.words ? `: ${shownText(values[p.words])}` : ''));
  }
  // 11.1 counts a time outside Germany, and any other gap, as a break. Never
  // decided here: no V0805 is added.
  if (branches(a).asks11 && a.sections.care?.interrupted === 'no') {
    if (a.sections.abroad?.abroad === 'yes')
      out.push(
        '§ 11.1: the client says there was no break, but a child was raised outside Germany (§ 6.1). The form counts a stay outside Germany as a break, and then wants a V0805 for every child. Please check.'
      );
    for (const s of sections.filter((x) => x.kind === 'child')) {
      const asked = visible(s.fields, a.sections[s.id] ?? {});
      if (
        asked.some((f) => f.key === 'raised') &&
        rowsOf(a, s.id, 'raised').length > 1
      )
        out.push(
          `§ 11.1: the client says there was no break, but gives more than one period for ${childName(a, s.childKey!)} (§ 2). Please check if a V0805 is needed.`
        );
    }
  }
  const unknown = sections.flatMap((s) => {
    const values = a.sections[s.id] ?? {};
    return visible(s.fields, values).flatMap((f) => {
      const where = (nr = f.nr ?? SECTIONS[s.kind].part) =>
        `${nr}${s.childKey ? `, ${childName(a, s.childKey)}` : ''}`;
      if (f.type === 'list')
        return rowsOf(a, s.id, f.key).flatMap((row, i) =>
          visible(f.fields!, row)
            .filter((x) => row[x.key] === UNKNOWN)
            .map((x) => `${where(x.nr)}: ${f.label} ${i + 1}, ${x.label}`)
        );
      return values[f.key] === UNKNOWN ? [`${where()}: ${f.label}`] : [];
    });
  });
  return [...out, ...unknown.map((u) => `Not known (§ ${u})`)];
}
