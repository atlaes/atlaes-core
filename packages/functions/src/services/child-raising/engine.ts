/**
 * The rules of the child-raising questionnaire: which sections are asked,
 * what is missing, how far each child is. Pure; the questions are in
 * ./questions.ts, the V0805 branches in ./supplements.ts.
 */

import {
  EVIDENCE,
  SECTIONS,
  UNKNOWN,
  type EvidenceKind,
  type Field,
  type SectionKind,
} from './questions';
import { maybeRaisedInEu, NOTHING_SETTLED, type Settled } from './conditions';
import { branchesOf, childConfirmation, type Branches } from './supplements';

export type Row = Record<string, string>;
export type Values = Record<string, string | Row[]>;

/**
 * Everything the client answered. Answers that do not apply at the moment
 * stay here, so that going back and forth loses nothing; they are in no form.
 */
export interface Answers {
  /** The children of the request, in order. */
  children: string[];
  /** By section id: 'care', 'child:<key>', 'supplement:<key>', … */
  sections: Record<string, Values>;
  /** '<child>:<kind>' → why the client cannot send this certificate. */
  noEvidence: Record<string, string>;
}

export const emptyAnswers = (): Answers => ({
  children: [],
  sections: {},
  noEvidence: {},
});

export const LIMITS = {
  text: 200,
  long: 1500,
  rows: 20,
  children: 12,
} as const;

export interface Section {
  id: string;
  kind: SectionKind;
  childKey: string | null;
  fields: readonly Field[];
}

const PER_CHILD: SectionKind[] = ['child', 'supplement', 'child_confirmation'];

export const sectionId = (kind: SectionKind, childKey?: string | null) =>
  childKey ? `${kind}:${childKey}` : kind;

const valueOf = (a: Answers, id: string, key: string): string | undefined => {
  const v = a.sections[id]?.[key];
  return typeof v === 'string' && v ? v : undefined;
};
export const rowsOf = (a: Answers, id: string, key: string): Row[] => {
  const v = a.sections[id]?.[key];
  return Array.isArray(v) ? v : [];
};

export function branches(a: Answers): Branches {
  return branchesOf({
    role: valueOf(a, 'applicant', 'role'),
    children: a.children.map((key) => ({
      key,
      relation: valueOf(a, `child:${key}`, 'relation'),
    })),
    arrangement: valueOf(a, 'care', 'arrangement'),
    interrupted: valueOf(a, 'care', 'interrupted'),
    otherPrimary: valueOf(a, 'care', 'otherPrimary'),
  });
}

/** The fields of a V0805 that apply to this child and applicant. */
function supplementFields(a: Answers, childKey: string): readonly Field[] {
  const relation = valueOf(a, `child:${childKey}`, 'relation');
  const own = relation === 'biological';
  const isMother =
    valueOf(a, 'applicant', 'role') === 'mother' &&
    (own || relation === 'adopted');
  return SECTIONS.supplement.fields.filter(
    (f) =>
      !(own && ['relationSince', 'authority'].includes(f.key)) &&
      !(isMother && f.key.startsWith('mother'))
  );
}

/** 6.3 only where a child was, or may have been, raised in the EU. */
function insuranceFields(a: Answers): readonly Field[] {
  const abroad =
    valueOf(a, 'abroad', 'abroad') === 'yes'
      ? rowsOf(a, 'abroad', 'periods').map((r) => r.country ?? '')
      : [];
  return maybeRaisedInEu(abroad)
    ? SECTIONS.insurance.fields
    : SECTIONS.insurance.fields.filter((f) => f.nr !== '6.3');
}

/**
 * What is asked with the answers as they are, in the order of the form.
 * `settled`: what the claim answers already (conditions.ts).
 */
export function sectionsOf(
  a: Answers,
  settled: Settled = NOTHING_SETTLED
): Section[] {
  const b = branches(a);
  const abroad = valueOf(a, 'abroad', 'abroad');
  const section = (
    kind: SectionKind,
    childKey: string | null = null,
    fields: readonly Field[] = SECTIONS[kind].fields
  ): Section => ({ id: sectionId(kind, childKey), kind, childKey, fields });
  const supplement = (key: string): Section[] =>
    b.supplements.some((s) => s.childKey === key)
      ? [
          section('supplement', key, supplementFields(a, key)),
          ...(childConfirmation(rowsOf(a, `supplement:${key}`, 'care'))
            ? [section('child_confirmation', key)]
            : []),
        ]
      : [];
  // Asked per child where every child has a V0805.
  const perChild = b.supplements.length === a.children.length;
  return [
    section(
      'applicant',
      null,
      SECTIONS.applicant.fields.filter((f) => !settled.has(f.key))
    ),
    ...a.children.map((key) => section('child', key)),
    ...(
      ['residence', 'provision', 'income', 'abroad'] satisfies SectionKind[]
    ).map((k) => section(k)),
    // Both are about the time abroad. "I don't know" is not a no.
    ...(abroad === 'yes' || abroad === UNKNOWN
      ? [section('work'), section('insurance', null, insuranceFields(a))]
      : []),
    section('refugee'),
    section('resettler'),
    section('nationality'),
    section('service'),
    ...(b.asks11 ? [section('care')] : []),
    ...(b.confirmation113 ? [section('confirmation')] : []),
    ...(b.asks12
      ? [
          section(
            'carers',
            null,
            SECTIONS.carers.fields.filter(
              (f) => f.key !== 'periods' || !perChild
            )
          ),
        ]
      : []),
    ...a.children.flatMap(supplement),
    section('support'),
  ];
}

export const isPerChild = (kind: SectionKind) => PER_CHILD.includes(kind);

/** Of a section or a row: those asked with the values given. */
export const visible = (
  fields: readonly Field[],
  values: Values | Row
): Field[] =>
  fields.filter((f) =>
    (f.when ?? []).every(({ field, is }) => is.includes(String(values[field])))
  );

// ----------------------------------------------------------------- saving

/** What the client typed cannot be stored. `field` is its path. */
export class AnswerError extends Error {
  constructor(
    message: string,
    readonly field: string
  ) {
    super(message);
    this.name = 'AnswerError';
  }
}

const PARTIAL = /^\d{4}(-\d{2}(-\d{2})?)?$/;
/** A real day, month or year from 1900 on. */
export function isPartialDate(v: string): boolean {
  if (!PARTIAL.test(v)) return false;
  const full = v.length === 4 ? `${v}-01-01` : v.length === 7 ? `${v}-01` : v;
  const d = new Date(`${full}T00:00:00Z`);
  return (
    !Number.isNaN(d.getTime()) &&
    d.toISOString().startsWith(full) &&
    v >= '1900' &&
    v < '2100'
  );
}

/** As far as both are known. */
export function isBefore(a: string, b: string): boolean {
  const n = Math.min(a.length, b.length);
  return a.slice(0, n) < b.slice(0, n);
}

function cleanValue(f: Field, raw: unknown, path: string): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') throw new AnswerError('Not a text', path);
  const v = raw.trim();
  if (!v) return '';
  if (f.type === 'choice') {
    // An answer from before the choices changed stays; it is asked again.
    if (![...f.options!, ...(f.was ?? [])].some((x) => x.value === v))
      throw new AnswerError(`${f.label}: choose one of the answers`, path);
    return v;
  }
  if (v === UNKNOWN && f.mayBeUnknown) return v;
  if (f.type === 'date') {
    if (!isPartialDate(v))
      throw new AnswerError(`${f.label}: this is not a date`, path);
    return v;
  }
  const max = f.type === 'long' ? LIMITS.long : LIMITS.text;
  if (v.length > max)
    throw new AnswerError(`${f.label}: use at most ${max} characters`, path);
  return v;
}

/** The values of a section as they are stored; unknown keys are dropped. */
export function cleanSection(
  section: Section,
  raw: Record<string, unknown>
): Values {
  const out: Values = {};
  for (const f of section.fields) {
    const given = raw[f.key];
    if (f.type !== 'list') {
      out[f.key] = cleanValue(f, given, f.key);
      continue;
    }
    const rows = given ?? [];
    if (!Array.isArray(rows)) throw new AnswerError('Not a list', f.key);
    if (rows.length > LIMITS.rows)
      throw new AnswerError(
        `${f.label}: at most ${LIMITS.rows} entries`,
        f.key
      );
    out[f.key] = rows
      .map((row, i) => {
        const r = row && typeof row === 'object' ? row : {};
        return Object.fromEntries(
          f.fields!.map((x) => [
            x.key,
            cleanValue(
              x,
              (r as Record<string, unknown>)[x.key],
              `${f.key}.${i}.${x.key}`
            ),
          ])
        );
      })
      .filter((row) => Object.values(row).some(Boolean));
  }
  return out;
}

// --------------------------------------------------------------- complete

export interface Problem {
  field: string;
  message: string;
}

const MISSING = 'Please answer this question.';

function rowProblems(
  fields: readonly Field[],
  values: Values | Row,
  path = ''
): Problem[] {
  const out: Problem[] = [];
  for (const f of visible(fields, values)) {
    const field = path + f.key;
    const v = values[f.key];
    if (f.type === 'list') {
      const rows = Array.isArray(v) ? v : [];
      if (!rows.length && !f.optional)
        out.push({ field, message: 'Please add at least one entry.' });
      rows.forEach((r, i) =>
        out.push(...rowProblems(f.fields!, r, `${field}.${i}.`))
      );
      continue;
    }
    const given = v && !f.was?.some((x) => x.value === v);
    if (!given && !f.optional) out.push({ field, message: MISSING });
  }
  return out;
}

const known = (v: unknown): string | null =>
  typeof v === 'string' && v && v !== UNKNOWN ? v : null;

/** Start and end within one part or row. */
const SPANS = [
  ['from', 'to', 'The end is before the start.'],
  ['householdFrom', 'householdTo', 'The end is before the start.'],
  ['issued', 'until', 'The end is before the start.'],
  ['farmFrom', 'farmTo', 'The end is before the start.'],
  [
    'movedToGermany',
    'leftGermany',
    'This is before the day you moved to Germany.',
  ],
  ['birthDate', 'deathDate', 'This is before the date of birth.'],
] as const;
/** Only while the child lives; in § 12 of all children together. */
const IN_LIFE = [
  'raised',
  'care',
  'interruptions',
  'periods',
  'householdFrom',
  'householdTo',
  'relationSince',
];

/**
 * Dates that cannot be true, as far as they are known. Never stored, by the
 * client or by staff; a change of another part can still lead to one.
 */
export function impossibleDates(
  section: Section,
  a: Answers,
  today: string
): (Problem & { label: string })[] {
  const out: (Problem & { label: string })[] = [];
  const children = section.childKey
    ? [section.childKey]
    : section.kind === 'carers'
      ? a.children
      : [];
  const births = children.map((k) =>
    known(valueOf(a, `child:${k}`, 'birthDate'))
  );
  const death = section.childKey
    ? known(valueOf(a, `child:${section.childKey}`, 'deathDate'))
    : null;
  const problem = (
    f: Field,
    values: Values | Row,
    inLife: boolean,
    asked: readonly Field[]
  ): string | null => {
    const v = known(values[f.key])!;
    if (f.key !== 'until' && isBefore(today, v))
      return 'This date is in the future.';
    const span = SPANS.find(([, to]) => to === f.key);
    const start =
      span && asked.some((x) => x.key === span[0]) && known(values[span[0]]);
    if (start && isBefore(v, start)) return span[2];
    if (!inLife || !births.length) return null;
    if (births.every((b) => b && isBefore(v, b)))
      return births.length > 1
        ? 'This is before the first child was born.'
        : 'This is before the child was born.';
    return death && isBefore(death, v) ? 'This is after the child died.' : null;
  };
  const check = (
    fields: readonly Field[],
    values: Values | Row,
    path: string,
    inLife: boolean
  ): void => {
    const asked = visible(fields, values);
    for (const f of asked) {
      const lives = inLife || IN_LIFE.includes(f.key);
      const v = values[f.key];
      if (Array.isArray(v))
        v.forEach((row, i) =>
          check(f.fields!, row, `${path}${f.key}.${i}.`, lives)
        );
      else if (f.type === 'date' && known(v)) {
        const message = problem(f, values, lives, asked);
        if (message) out.push({ field: path + f.key, label: f.label, message });
      }
    }
  };
  check(section.fields, a.sections[section.id] ?? {}, '', false);
  return out;
}

/** What still has to be answered or put right in this section. */
export const problemsOf = (
  section: Section,
  a: Answers,
  today: string
): Problem[] => [
  ...rowProblems(section.fields, a.sections[section.id] ?? {}),
  ...impossibleDates(section, a, today).map(({ field, message }) => ({
    field,
    message,
  })),
];

export interface NeededEvidence {
  childKey: string;
  kind: EvidenceKind;
  label: string;
}

/** The certificates of each child: only what belongs to its own status. */
export const neededEvidence = (a: Answers): NeededEvidence[] =>
  a.children.flatMap((childKey) => {
    const relation = valueOf(a, `child:${childKey}`, 'relation');
    const kinds: EvidenceKind[] = ['birth_certificate'];
    if (['adopted', 'step', 'foster'].includes(relation ?? ''))
      kinds.push('relation_proof');
    return kinds.map((kind) => ({ childKey, kind, label: EVIDENCE[kind] }));
  });

export const evidenceKey = (e: { childKey: string; kind: string }) =>
  `${e.childKey}:${e.kind}`;

/** One change of the answers, by the client or by staff. */
export type Change =
  | { section: string; values: Record<string, unknown> }
  | { addChild: true }
  | { removeChild: string }
  /** evidenceKey, and why it cannot be sent; empty: it can. */
  | { evidence: string; note: string };

/** `newKey`: of a child that is added. */
export function applyChange(
  a: Answers,
  c: Change,
  newKey: string,
  settled: Settled = NOTHING_SETTLED
): Answers {
  if ('addChild' in c) {
    if (a.children.length >= LIMITS.children)
      throw new AnswerError(`At most ${LIMITS.children} children`, 'children');
    return { ...a, children: [...a.children, newKey] };
  }
  if ('removeChild' in c) {
    const key = c.removeChild;
    if (!a.children.includes(key))
      throw new AnswerError('This child is not listed', 'children');
    const without = <T>(all: Record<string, T>, is: (k: string) => boolean) =>
      Object.fromEntries(Object.entries(all).filter(([k]) => !is(k)));
    return {
      children: a.children.filter((k) => k !== key),
      sections: without(a.sections, (k) => k.endsWith(`:${key}`)),
      noEvidence: without(a.noEvidence, (k) => k.startsWith(`${key}:`)),
    };
  }
  if ('evidence' in c) {
    if (!neededEvidence(a).some((e) => evidenceKey(e) === c.evidence))
      throw new AnswerError('This document is not asked for', c.evidence);
    const { [c.evidence]: _, ...rest } = a.noEvidence;
    const note = c.note.trim().slice(0, LIMITS.long);
    return {
      ...a,
      noEvidence: note ? { ...rest, [c.evidence]: note } : rest,
    };
  }
  const section = sectionsOf(a, settled).find((s) => s.id === c.section);
  if (!section)
    throw new AnswerError(
      'This part is not asked with your answers. Reload the page.',
      c.section
    );
  // A question that is left out now keeps its answer until it is asked again.
  const asked = new Set(section.fields.map((f) => f.key));
  const stored = a.sections[section.id] ?? {};
  const kept = SECTIONS[section.kind].fields.filter(
    (f) => !asked.has(f.key) && f.key in stored
  );
  return {
    ...a,
    sections: {
      ...a.sections,
      [section.id]: {
        ...cleanSection(section, c.values),
        ...Object.fromEntries(kept.map((f) => [f.key, stored[f.key]])),
      },
    },
  };
}

export interface Progress {
  done: number;
  total: number;
}
export interface FullProgress extends Progress {
  children: (Progress & { key: string })[];
}

/** Steps done, in all and for each child; a certificate is a step too. */
export function progressOf(
  a: Answers,
  /** evidenceKey of what is on file. */
  onFile: ReadonlySet<string>,
  today: string,
  settled: Settled = NOTHING_SETTLED
): FullProgress {
  const steps = [
    ...sectionsOf(a, settled).map((s) => ({
      childKey: s.childKey,
      done: !problemsOf(s, a, today).length,
    })),
    ...neededEvidence(a).map((e) => ({
      childKey: e.childKey,
      done: onFile.has(evidenceKey(e)) || !!a.noEvidence[evidenceKey(e)],
    })),
  ];
  const count = (list: typeof steps): Progress => ({
    done: list.filter((s) => s.done).length,
    total: list.length,
  });
  return {
    ...count(steps),
    children: a.children.map((key) => ({
      key,
      ...count(steps.filter((s) => s.childKey === key)),
    })),
  };
}

export const isComplete = (a: Answers, p: Progress): boolean =>
  a.children.length > 0 && p.done === p.total;

export const childName = (a: Answers, key: string): string => {
  const n = a.children.indexOf(key) + 1;
  return (
    [
      valueOf(a, `child:${key}`, 'firstName'),
      valueOf(a, `child:${key}`, 'lastName'),
    ]
      .filter(Boolean)
      .join(' ') || (n ? `Child ${n}` : 'Child')
  );
};
