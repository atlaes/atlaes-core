/**
 * Claim row -> input of the surviving-spouse pack (launch task 182). Pure.
 * Two people: the late spouse is the insured person, the client applies.
 * The insured person's data (insurance number, date of leaving Germany,
 * last German address, contribution time) comes from claims.late_spouse
 * only: what is empty there is missing, whatever the client entered about
 * themselves. The sex on the claim is the client's.
 */
import {
  compactNumber,
  withInsuredPerson,
  type LateSpouseDetails,
} from '../survivor-claim';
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

/** The client is checked like any other client, without what is not theirs. */
const OF_THE_INSURED = [
  'insurance number (VSNR)',
  'date of leaving Germany',
  'last German address',
  'German contribution months',
];

/** Months from which the insured person had met the waiting period. */
const WAITING_PERIOD_MONTHS = 60;

export function survivorPackMapping(claim: DrvClaimFields): DrvPackMapping {
  const c = withInsuredPerson(claim);
  const own = drvPackClientFromClaim({
    ...c,
    claimType: null,
    // Not printed for a survivor: no reply form (Johannes, 17 Dec 2026).
    germanContributionMonths: c.germanContributionMonths ?? 0,
    // Staff said that there is no day to print.
    moveOutDate:
      c.moveOutDate || (claim.lateSpouse?.leftGermanyUnknown ? '-' : null),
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
  need('postal code of the last German address', c.germanPostalCode);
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
      'V0901 section 2: staff marked that the late spouse never left Germany or that the day is not known; the field is empty.'
    );
  if (!c.vsnr)
    notes.push(
      'The late spouse’s insurance number is not known; the forms leave it empty.'
    );
  else {
    if (c.vsnr === compactNumber(claim.svNummer))
      notes.push(
        'The insurance number is also the one the client gave as their own; check that it is the late spouse’s.'
      );
    // Digits 3 to 8 of the number: the date of birth, DDMMYY.
    const [y, m, d] = ls.dateOfBirth!.split('-');
    if (c.vsnr.slice(2, 8) !== `${d}${m}${y.slice(2)}`)
      notes.push(
        'The insurance number contains another date of birth than the late spouse’s; check whose number it is.'
      );
  }
  const months = c.germanContributionMonths;
  if (months === null)
    notes.push(
      `The late spouse’s German contribution time is not recorded. From ${WAITING_PERIOD_MONTHS} months a refund may not be possible: check it.`
    );
  else if (months >= WAITING_PERIOD_MONTHS)
    notes.push(
      `The late spouse has ${months} months of German contributions. From ${WAITING_PERIOD_MONTHS} months a refund may not be possible: ask the law firm.`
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
