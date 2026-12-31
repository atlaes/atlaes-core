/**
 * Claim row -> input of the surviving-spouse pack (launch task 182). Pure.
 * Two people: the late spouse is the insured person, the client applies.
 * On these claims the pack data staff keep (insurance number, date of
 * leaving Germany, last German address) is the late spouse's; the sex is
 * the client's.
 */
import type { LateSpouseDetails } from '../survivor-claim';
import {
  countryIso,
  countryNameDe,
  drvPackClientFromClaim,
  type DrvClaimFields,
  type DrvPackMapping,
} from '../law-firm-pack';
import { resolveCarrierForPack } from './resolve-carrier';
import { SURVIVOR_COPY_LABELS } from './survivor-texts';

/** Staff's answers for section 3, kept with the other V0901 answers. */
export interface SurvivorAnswers {
  maritalStatus?: string | null;
  otherSurvivors?: boolean | null;
}
export function survivorAnswersOf(v0901Answers: unknown): SurvivorAnswers {
  const s = (v0901Answers as { survivor?: SurvivorAnswers } | null)?.survivor;
  return s && typeof s === 'object' ? s : {};
}

const compact = (v: string | null | undefined) =>
  (v ?? '').replace(/[\s\-/.]+/g, '').toUpperCase();

/** The client is checked like any other client, without what is not theirs. */
const OF_THE_INSURED = [
  'insurance number (VSNR)',
  'date of leaving Germany',
  'last German address',
  'German contribution months',
];

export function survivorPackMapping(c: DrvClaimFields): DrvPackMapping {
  const own = drvPackClientFromClaim({
    ...c,
    claimType: null,
    // Not printed for a survivor: no reply form (Johannes, 17 Dec 2026).
    germanContributionMonths: c.germanContributionMonths ?? 0,
    // Asked of nobody who never left: a warning is enough.
    moveOutDate: c.moveOutDate || '-',
  });
  const missing = own.missing.map((m) =>
    OF_THE_INSURED.some((o) => m.startsWith(o)) ? `late spouse: ${m}` : m
  );
  const ls: LateSpouseDetails = c.lateSpouse ?? {};
  const need = (label: string, ok: unknown) => {
    if (!ok) missing.push(`late spouse: ${label}`);
  };
  const citizenshipIso = countryIso(ls.nationality);
  need('first name', ls.firstName);
  need('last name', ls.lastName);
  need('date of birth', ls.dateOfBirth);
  need('place of birth', ls.placeOfBirth);
  need('nationality', ls.nationality);
  if (ls.nationality)
    need('nationality as a recognised country', citizenshipIso);
  need('sex', ls.gender);
  need('date of death', ls.dateOfDeath);
  need(
    'cause of death, or that it is not known',
    ls.causeOfDeath || ls.causeUnknown
  );
  need(
    'whether the death was an accident (V0901 9.1)',
    typeof ls.deathFromAccident === 'boolean'
  );
  const { residenceIso } = own;
  if (missing.length || !own.client)
    return { client: null, citizenshipIso, residenceIso, missing };

  const notes: string[] = [];
  if (!c.moveOutDate)
    notes.push(
      'V0901 section 2: the day the late spouse left Germany is not recorded; the field is empty.'
    );
  if (ls.svNummer && compact(ls.svNummer) !== compact(c.vsnr))
    notes.push(
      'The insurance number differs from the one the client gave for the late spouse; compare them.'
    );
  else if (!ls.svNummer && c.vsnr && compact(c.vsnr) === compact(c.svNummer))
    notes.push(
      'The insurance number was entered as the client’s own; check that it is the late spouse’s.'
    );
  const officeFor = (citizenship: string) =>
    resolveCarrierForPack({
      lastOffice: 'UNKNOWN',
      vsnr: c.vsnr ?? '',
      citizenship,
      residence: residenceIso!,
    }).carrierName;
  if (officeFor(citizenshipIso!) !== officeFor(own.citizenshipIso!))
    notes.push(
      'The pension office was chosen by the late spouse’s nationality; the client’s nationality leads to another office.'
    );
  const { maritalStatus, otherSurvivors } = survivorAnswersOf(c.v0901Answers);
  return {
    client: {
      ...own.client,
      citizenshipLabel:
        countryNameDe(own.citizenshipIso) ?? own.client.citizenshipLabel,
      dateLeftGermany: c.moveOutDate ?? '',
      survivor: {
        firstName: ls.firstName!,
        lastName: ls.lastName!,
        birthName: ls.birthName || null,
        formerNames: ls.formerNames || null,
        dateOfBirth: ls.dateOfBirth!,
        placeOfBirth: ls.placeOfBirth!,
        citizenship: countryNameDe(citizenshipIso) ?? ls.nationality!,
        sex: ls.gender === 'other' ? null : ls.gender!,
        dateOfDeath: ls.dateOfDeath!,
        // Ticked "I don't know": what is typed next to it is not used.
        causeOfDeath: ls.causeUnknown ? null : ls.causeOfDeath!,
        deathFromAccident: ls.deathFromAccident!,
        maritalStatus: maritalStatus?.trim() || null,
        otherSurvivors: otherSurvivors ?? null,
        notes,
      },
    },
    // The insured person's: it decides the pension office.
    citizenshipIso,
    residenceIso,
    missing: [],
  };
}

/** What a survivor pack prints besides an ordinary one; {} for the others. */
export const survivorContent = (c: {
  claimType?: string | null;
  lateSpouse?: LateSpouseDetails | null;
}): { lateSpouse?: LateSpouseDetails | null } =>
  c.claimType === 'surviving_spouse'
    ? { lateSpouse: c.lateSpouse ?? null }
    : {};

/** The insured person on the firm's case screen. */
export function survivorCopyFields(c: {
  survivorPack?: boolean;
  lateSpouse?: LateSpouseDetails | null;
}): { key: string; label: string; value: string | null }[] {
  if (!c.survivorPack) return [];
  const ls = c.lateSpouse ?? {};
  const day = (v?: string) => v?.split('-').reverse().join('.') ?? null;
  const name = [ls.firstName, ls.lastName].filter(Boolean).join(' ');
  return [
    {
      key: 'insuredName',
      label: SURVIVOR_COPY_LABELS.insured,
      value: name || null,
    },
    {
      key: 'insuredDateOfBirth',
      label: SURVIVOR_COPY_LABELS.dateOfBirth,
      value: day(ls.dateOfBirth),
    },
    {
      key: 'insuredDateOfDeath',
      label: SURVIVOR_COPY_LABELS.dateOfDeath,
      value: day(ls.dateOfDeath),
    },
  ];
}
