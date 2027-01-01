/**
 * What staff check on a GPR claim before approval, point by point (launch
 * handover v1.2 ch. 03), and what an answer is worth later. Pure; the
 * database part is services/claim-checks.ts.
 *
 * An answer belongs to the files it was given for. Once one of them is
 * replaced the answer no longer counts and the point is open again.
 */

import { createHash } from 'crypto';
import type { ClaimDocumentRole } from '../drizzle/schema/claims';
import { addCalendarMonths, type IsoDate } from './client-updates/schedule';

export interface GprCheck {
  key: string;
  label: string;
  /** The five decisions about the certified A1002 stand together. */
  group: 'a1002' | null;
  /** The answer is about these files. */
  roles: readonly ClaimDocumentRole[];
  /** What to write when it is not in order; then the note is required. */
  notePrompt: string | null;
}

const check = (
  key: string,
  label: string,
  roles: readonly ClaimDocumentRole[],
  notePrompt: string | null = null
): GprCheck => ({ key, label, group: null, roles, notePrompt });

const a1002 = (key: string, label: string): GprCheck => ({
  key,
  label,
  group: 'a1002',
  roles: ['certified_id_form'],
  notePrompt: null,
});

export const A1002_DECISIONS: readonly GprCheck[] = [
  a1002('a1002_client_signature', 'Customer signature'),
  a1002('a1002_date', 'Completed date'),
  a1002('a1002_certification', 'Certification'),
  a1002('a1002_official_signature', 'Official signature'),
  a1002('a1002_official_stamp', 'Official stamp or seal'),
];

const COMMON: readonly GprCheck[] = [
  check(
    'passport',
    'Passport is legible and valid; name and date of birth match what the client entered',
    ['passport']
  ),
  check(
    'signatures',
    'The required signatures match one another and the passport',
    ['passport', 'certified_id_form'],
    'Which page is affected?'
  ),
  check(
    'bank',
    'The account holder is named and the required bank fields are filled in. A third-party holder is allowed; the payout has its own checks',
    ['bank_proof']
  ),
  check(
    'a1002_identity',
    'The person on the A1002 is the person on the passport',
    ['certified_id_form', 'passport']
  ),
  ...A1002_DECISIONS,
];

const DEREGISTRATION = check(
  'abmeldung',
  'Deregistration: the proof or the chosen service, the last German address and the departure date match',
  ['abmeldung']
);

/** The intake asks a surviving spouse for no deregistration. */
const SURVIVOR: readonly GprCheck[] = [
  check(
    'late_spouse',
    'Death certificate and the late spouse’s passport are readable and match the late spouse details',
    ['death_certificate', 'deceased_passport']
  ),
  check(
    'marriage_certificate',
    'Marriage certificate names both spouses and was issued after the date of death',
    ['marriage_certificate']
  ),
];

export function gprChecks(survivor: boolean): GprCheck[] {
  return [...COMMON, ...(survivor ? SURVIVOR : [DEREGISTRATION])];
}

/**
 * Only on a claim whose intake left something to look at (intake-checks.ts).
 * Answered again when the passport file or the findings change.
 */
export const INTAKE_ITEM = 'intake_findings';
export interface IntakeNote {
  key: string;
  text: string;
  about?: string;
}
export function intakeCheck(notes: readonly { text: string }[]): GprCheck {
  return check(
    INTAKE_ITEM,
    `From the application, please decide if the case can go on: ${notes
      .map((n) => n.text)
      .join('; ')}`,
    ['passport']
  );
}

/** Only while the pack of a surviving spouse is built here (survivor-check.ts). */
export const SURVIVOR_ITEM = 'survivor_pack_data';

/** The findings an answer was given for: other dates or files, open again. */
const intakeVersion = (notes: readonly IntakeNote[]): string =>
  notes
    .map(
      (n) =>
        `${n.key}:${createHash('sha256')
          .update(`${n.text}\n${n.about ?? ''}`)
          .digest('hex')
          .slice(0, 12)}`
    )
    .join(',');

/** The tick of the old list that stood for this point. */
const oldTickOf = (key: string) => (key.startsWith('a1002_') ? 'a1002' : key);

/** Not on the list: the date the office wrote, and the approval itself. */
export const CERTIFIED_ON = 'a1002_certified_on';
export const APPROVAL = 'approval';

export interface CheckedDocument {
  documentId: string;
  role: string;
  /** Put on the claim. */
  addedAt: Date | null;
  /** Reached us. */
  uploadedAt: Date | null;
}

/** The files behind an answer; '' = none. `null` roles: every file. */
export function versionOf(
  docs: readonly CheckedDocument[],
  roles: readonly string[] | null
): string {
  return docs
    .filter((d) => !roles || roles.includes(d.role))
    .map((d) => d.documentId)
    .sort()
    .join(',');
}

export interface SavedAnswer {
  item: string;
  answer: 'ok' | 'not_ok' | 'cleared';
  note: string | null;
  certifiedOn: IsoDate | null;
  documentVersion: string;
  answeredBy: string | null;
  answeredAt: Date;
}

export interface CheckState {
  key: string;
  label: string;
  group: 'a1002' | null;
  notePrompt: string | null;
  answer: 'ok' | 'not_ok' | null;
  note: string | null;
  answeredBy: string | null;
  answeredAt: Date | null;
  /** Answered before, for a file that was replaced since. */
  outdated: boolean;
  /** From the tick of an approval before the points were kept one by one. */
  fromEarlierApproval: boolean;
  /** Send it back with the answer. */
  version: string;
  /** Nothing to look at yet: no certified form on the claim. */
  noDocument: boolean;
  /** Data is missing: cannot be answered "in order" yet. */
  incomplete?: boolean;
}

export interface EarlierApproval {
  ticks: Record<string, unknown> | null;
  /** The last approval; files put on the claim later are not covered. */
  at: Date | null;
}

export function checkStates(input: {
  survivor: boolean;
  docs: readonly CheckedDocument[];
  /** The latest answer per point. */
  saved: ReadonlyMap<string, SavedAnswer>;
  earlier: EarlierApproval;
  /** What the intake left for staff; none: no such point. */
  intake?: readonly IntakeNote[];
  /** What the survivor pack prints and warns about. */
  survivorPack?: { key: string; text: string; incomplete: boolean } | null;
}): CheckState[] {
  const { docs, saved, earlier, intake = [], survivorPack } = input;
  return [
    ...gprChecks(input.survivor),
    ...(intake.length ? [intakeCheck(intake)] : []),
    ...(survivorPack ? [check(SURVIVOR_ITEM, survivorPack.text, [])] : []),
  ].map((c) => {
    const version =
      versionOf(docs, c.roles) +
      (c.key === INTAKE_ITEM ? `|${intakeVersion(intake)}` : '') +
      (c.key === SURVIVOR_ITEM ? survivorPack!.key : '');
    const mine = saved.get(c.key);
    const base = {
      key: c.key,
      label: c.label,
      group: c.group,
      notePrompt: c.notePrompt,
      version,
      noDocument:
        c.key.startsWith('a1002_') &&
        !docs.some((d) => d.role === 'certified_id_form'),
      ...(c.key === SURVIVOR_ITEM && survivorPack!.incomplete
        ? { incomplete: true }
        : {}),
    };
    if (mine) {
      const current = mine.documentVersion === version;
      const answer = current && mine.answer !== 'cleared' ? mine.answer : null;
      return {
        ...base,
        answer,
        note: answer ? mine.note : null,
        answeredBy: answer ? mine.answeredBy : null,
        answeredAt: answer ? mine.answeredAt : null,
        outdated: !current && mine.answer !== 'cleared',
        fromEarlierApproval: false,
      };
    }
    const ticked =
      (earlier.ticks?.[c.key] === true ||
        earlier.ticks?.[oldTickOf(c.key)] === true) &&
      earlier.at !== null;
    const covered =
      ticked &&
      docs
        .filter((d) => (c.roles as readonly string[]).includes(d.role))
        .every((d) => !!d.addedAt && d.addedAt <= earlier.at!);
    return {
      ...base,
      answer: covered ? ('ok' as const) : null,
      note: null,
      answeredBy: null,
      answeredAt: covered ? earlier.at : null,
      outdated: ticked && !covered,
      fromEarlierApproval: covered,
    };
  });
}

/** Why the claim cannot be approved; null when every point is in order. */
export function checksStop(states: readonly CheckState[]): string | null {
  const list = (s: readonly CheckState[]) =>
    s
      .map((c) => (c.group === 'a1002' ? `A1002: ${c.label}` : c.label))
      .join('; ');
  const wrong = states.filter((c) => c.answer === 'not_ok');
  const open = states.filter((c) => c.answer === null);
  const parts = [
    wrong.length ? `not in order: ${list(wrong)}` : null,
    open.length ? `not checked yet: ${list(open)}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join('. Also ') : null;
}

// ------------------------------------------------ how old the A1002 may be

export interface A1002Validity {
  months: number;
  /** Nobody recorded the date on the form. */
  withoutDate: 'upload' | 'staff';
}

export interface A1002Age {
  /** Where the date comes from; null: no date to go by. */
  basis: 'form' | 'upload' | null;
  date: IsoDate | null;
  /** The last day the form can be filed. */
  validUntil: IsoDate | null;
  /** On `today`. */
  tooOld: boolean;
  /** Fine today, but not any more on the earliest filing date. */
  tooOldWhenFiled: boolean;
}

/** Valid through exactly `months` calendar months after its date. */
export function a1002Age(input: {
  certifiedOn: IsoDate | null;
  uploadedOn: IsoDate | null;
  fileFrom: IsoDate | null;
  today: IsoDate;
  validity: A1002Validity;
}): A1002Age {
  const basis = input.certifiedOn
    ? 'form'
    : input.uploadedOn && input.validity.withoutDate === 'upload'
      ? 'upload'
      : null;
  if (!basis)
    return {
      basis,
      date: null,
      validUntil: null,
      tooOld: false,
      tooOldWhenFiled: false,
    };
  const date = basis === 'form' ? input.certifiedOn! : input.uploadedOn!;
  const validUntil = addCalendarMonths(date, input.validity.months);
  const tooOld = input.today > validUntil;
  return {
    basis,
    date,
    validUntil,
    tooOld,
    tooOldWhenFiled: !tooOld && !!input.fileFrom && input.fileFrom > validUntil,
  };
}
