/**
 * Submission pack generation for the law-firm portal: maps a claim row to
 * the DRV pack input, reports what is still missing, and freezes the
 * generated PDF on the case. The pure mapping is exported for tests; the
 * storage step lives in `LawFirmService`.
 */

import { PDFDocument } from 'pdf-lib';
import { appendImageAsA4Page } from './claim-pdf/normalize-a4';
import { splitStreetHouseNumber } from './claim-pdf/format';
import { COUNTRY_NAME_DE } from './drv-pack/register';
import type { PackClient } from './drv-pack/pack';
import { survivorPackMapping } from './drv-pack/survivor';
import type { LateSpouseDetails } from './survivor-claim';
import type { Sex } from './drv-pack/v0901-form';
import { sanitizeV0901Overrides } from './drv-pack/v0901-answers';
import { routingLabelFor } from './payout-flow/intake-profiles';
import {
  mapV0901Bank,
  type ClientBankAccount,
  type V0901BankMapping,
} from './drv-pack/v0901-bank';

/** Minimal claim shape the mapper needs (subset of claims.$inferSelect). */
export interface DrvClaimFields {
  /** 'surviving_spouse': built only with `survivorPack` (see below). */
  claimType?: string | null;
  /** Set by withSurvivorPack (survivor-pack.ts) while the setting is on. */
  survivorPack?: boolean;
  lateSpouse?: LateSpouseDetails | null;
  /** The client's own number as typed; the late spouse's is in lateSpouse. */
  svNummer?: string | null;
  firstName: string | null;
  lastName: string | null;
  dateOfBirth: string | null;
  nationality: string | null;
  placeOfBirth: string | null;
  passportNumber: string | null;
  passportIssueDate?: string | null;
  passportExpiryDate?: string | null;
  currentAddressLine1: string | null;
  currentAddressLine2: string | null;
  currentCity: string | null;
  currentPostalCode: string | null;
  currentCountry: string | null;
  germanStreet: string | null;
  germanPostalCode: string | null;
  germanCity: string | null;
  moveOutDate: string | null;
  vsnr: string | null;
  /** Set when ops allowed the pack without a VSNR. */
  vsnrWaivedAt?: Date | string | null;
  sex: string | null;
  birthName: string | null;
  /** Other previous surnames (V0901 "Frühere Namen", migration 0046). */
  formerNames?: string | null;
  phone: string | null;
  germanContributionMonths: number | null;
  /** Ops overrides of the V0901 answers (claims.v0901_answers). */
  v0901Answers?: unknown;
  // Client's confirmed bank record (direct route: V0901 section 11).
  accountHolderName?: string | null;
  bankName?: string | null;
  iban?: string | null;
  swiftBic?: string | null;
  accountNumber?: string | null;
  bsb?: string | null;
  /** Local clearing code of the intake's currency profile (0046). */
  bankRoutingCode?: string | null;
  requestedCurrency?: string | null;
  preferredCurrency?: string | null;
  bankStreet?: string | null;
  bankCity?: string | null;
  bankPostalCode?: string | null;
  bankCountry?: string | null;
}

const ENGLISH_COUNTRY_ISO: Record<string, string> = {
  india: 'IN',
  'united states': 'US',
  usa: 'US',
  'united states of america': 'US',
  australia: 'AU',
  canada: 'CA',
  'south korea': 'KR',
  korea: 'KR',
  japan: 'JP',
  china: 'CN',
  brazil: 'BR',
  mexico: 'MX',
  turkey: 'TR',
  türkiye: 'TR',
  israel: 'IL',
  philippines: 'PH',
  'bosnia and herzegovina': 'BA',
  serbia: 'RS',
  kosovo: 'XK',
  montenegro: 'ME',
  'north macedonia': 'MK',
  albania: 'AL',
  morocco: 'MA',
  tunisia: 'TN',
  'united kingdom': 'GB',
  uk: 'GB',
  chile: 'CL',
  uruguay: 'UY',
  moldova: 'MD',
  argentina: 'AR',
  colombia: 'CO',
  peru: 'PE',
  mozambique: 'MZ',
  'new zealand': 'NZ',
  'south africa': 'ZA',
  thailand: 'TH',
  vietnam: 'VN',
  indonesia: 'ID',
  pakistan: 'PK',
  nigeria: 'NG',
  egypt: 'EG',
};

/**
 * ICAO / ISO 3166-1 alpha-3 codes as printed in a passport MRZ and often
 * returned by the passport OCR as the nationality ("PHL", "IND"). Germany's
 * MRZ code is the single letter "D".
 */
const ALPHA3_ISO: Record<string, string> = {
  D: 'DE',
  DEU: 'DE',
  AFG: 'AF',
  ALB: 'AL',
  DZA: 'DZ',
  ARG: 'AR',
  ARM: 'AM',
  AUS: 'AU',
  AUT: 'AT',
  AZE: 'AZ',
  BGD: 'BD',
  BLR: 'BY',
  BEL: 'BE',
  BOL: 'BO',
  BIH: 'BA',
  BRA: 'BR',
  BGR: 'BG',
  KHM: 'KH',
  CMR: 'CM',
  CAN: 'CA',
  CHL: 'CL',
  CHN: 'CN',
  COL: 'CO',
  CRI: 'CR',
  HRV: 'HR',
  CUB: 'CU',
  CYP: 'CY',
  CZE: 'CZ',
  DNK: 'DK',
  DOM: 'DO',
  ECU: 'EC',
  EGY: 'EG',
  SLV: 'SV',
  EST: 'EE',
  ETH: 'ET',
  FIN: 'FI',
  FRA: 'FR',
  GEO: 'GE',
  GHA: 'GH',
  GRC: 'GR',
  GTM: 'GT',
  HND: 'HN',
  HKG: 'HK',
  HUN: 'HU',
  ISL: 'IS',
  IND: 'IN',
  IDN: 'ID',
  IRN: 'IR',
  IRQ: 'IQ',
  IRL: 'IE',
  ISR: 'IL',
  ITA: 'IT',
  JAM: 'JM',
  JPN: 'JP',
  JOR: 'JO',
  KAZ: 'KZ',
  KEN: 'KE',
  KOR: 'KR',
  RKS: 'XK',
  XKX: 'XK',
  KGZ: 'KG',
  LVA: 'LV',
  LBN: 'LB',
  LTU: 'LT',
  LUX: 'LU',
  MYS: 'MY',
  MLT: 'MT',
  MEX: 'MX',
  MDA: 'MD',
  MNG: 'MN',
  MNE: 'ME',
  MAR: 'MA',
  MOZ: 'MZ',
  MMR: 'MM',
  NPL: 'NP',
  NLD: 'NL',
  NZL: 'NZ',
  NIC: 'NI',
  NGA: 'NG',
  MKD: 'MK',
  NOR: 'NO',
  PAK: 'PK',
  PAN: 'PA',
  PRY: 'PY',
  PER: 'PE',
  PHL: 'PH',
  POL: 'PL',
  PRT: 'PT',
  ROU: 'RO',
  RUS: 'RU',
  SAU: 'SA',
  SEN: 'SN',
  SRB: 'RS',
  SGP: 'SG',
  SVK: 'SK',
  SVN: 'SI',
  ZAF: 'ZA',
  ESP: 'ES',
  LKA: 'LK',
  SWE: 'SE',
  CHE: 'CH',
  SYR: 'SY',
  TWN: 'TW',
  TJK: 'TJ',
  TZA: 'TZ',
  THA: 'TH',
  TUN: 'TN',
  TUR: 'TR',
  TKM: 'TM',
  UGA: 'UG',
  UKR: 'UA',
  ARE: 'AE',
  GBR: 'GB',
  USA: 'US',
  URY: 'UY',
  UZB: 'UZ',
  VEN: 'VE',
  VNM: 'VN',
  ZWE: 'ZW',
};

/** Nationality as written in English on a passport ("Indian", "Filipino"). */
const DEMONYM_ISO: Record<string, string> = {
  afghan: 'AF',
  albanian: 'AL',
  algerian: 'DZ',
  american: 'US',
  argentine: 'AR',
  argentinian: 'AR',
  armenian: 'AM',
  australian: 'AU',
  austrian: 'AT',
  azerbaijani: 'AZ',
  bangladeshi: 'BD',
  belarusian: 'BY',
  bolivian: 'BO',
  bosnian: 'BA',
  brazilian: 'BR',
  british: 'GB',
  bulgarian: 'BG',
  cambodian: 'KH',
  cameroonian: 'CM',
  canadian: 'CA',
  chilean: 'CL',
  chinese: 'CN',
  colombian: 'CO',
  'costa rican': 'CR',
  croatian: 'HR',
  cuban: 'CU',
  czech: 'CZ',
  dominican: 'DO',
  ecuadorian: 'EC',
  egyptian: 'EG',
  ethiopian: 'ET',
  filipino: 'PH',
  filipina: 'PH',
  french: 'FR',
  georgian: 'GE',
  german: 'DE',
  ghanaian: 'GH',
  greek: 'GR',
  guatemalan: 'GT',
  honduran: 'HN',
  hungarian: 'HU',
  indian: 'IN',
  indonesian: 'ID',
  iranian: 'IR',
  iraqi: 'IQ',
  irish: 'IE',
  israeli: 'IL',
  italian: 'IT',
  jamaican: 'JM',
  japanese: 'JP',
  jordanian: 'JO',
  kazakh: 'KZ',
  kazakhstani: 'KZ',
  kenyan: 'KE',
  korean: 'KR',
  'south korean': 'KR',
  kosovar: 'XK',
  kosovan: 'XK',
  kyrgyz: 'KG',
  lebanese: 'LB',
  macedonian: 'MK',
  malaysian: 'MY',
  mexican: 'MX',
  moldovan: 'MD',
  mongolian: 'MN',
  montenegrin: 'ME',
  moroccan: 'MA',
  mozambican: 'MZ',
  nepalese: 'NP',
  nepali: 'NP',
  'new zealander': 'NZ',
  nicaraguan: 'NI',
  nigerian: 'NG',
  pakistani: 'PK',
  panamanian: 'PA',
  paraguayan: 'PY',
  peruvian: 'PE',
  polish: 'PL',
  portuguese: 'PT',
  romanian: 'RO',
  russian: 'RU',
  saudi: 'SA',
  senegalese: 'SN',
  serbian: 'RS',
  singaporean: 'SG',
  'south african': 'ZA',
  spanish: 'ES',
  'sri lankan': 'LK',
  swiss: 'CH',
  syrian: 'SY',
  taiwanese: 'TW',
  tajik: 'TJ',
  tanzanian: 'TZ',
  thai: 'TH',
  tunisian: 'TN',
  turkish: 'TR',
  ugandan: 'UG',
  ukrainian: 'UA',
  uruguayan: 'UY',
  uzbek: 'UZ',
  venezuelan: 'VE',
  vietnamese: 'VN',
  zimbabwean: 'ZW',
};

let intlEnglishNames: Map<string, string> | null = null;

/** Every English country name ICU knows ("Vietnam", "Sri Lanka") → ISO. */
function englishNameIso(lower: string): string | null {
  if (!intlEnglishNames) {
    intlEnglishNames = new Map();
    try {
      const names = new Intl.DisplayNames(['en'], { type: 'region' });
      for (let a = 65; a <= 90; a++) {
        for (let b = 65; b <= 90; b++) {
          const code = String.fromCharCode(a, b);
          const name = names.of(code);
          if (name && name !== code)
            intlEnglishNames.set(name.toLowerCase(), code);
        }
      }
    } catch {
      // Runtime without ICU region names: the static tables still apply.
    }
  }
  return intlEnglishNames.get(lower) ?? null;
}

function lookupCountry(raw: string): string | null {
  const v = raw.trim();
  if (/^[A-Za-z]{2}$/.test(v)) {
    const up = v.toUpperCase();
    return up === 'UK' ? 'GB' : up;
  }
  if (/^[A-Za-z]{1,3}$/.test(v) && ALPHA3_ISO[v.toUpperCase()])
    return ALPHA3_ISO[v.toUpperCase()];
  const lower = v.toLowerCase().replace(/\s+/g, ' ');
  if (ENGLISH_COUNTRY_ISO[lower]) return ENGLISH_COUNTRY_ISO[lower];
  if (DEMONYM_ISO[lower]) return DEMONYM_ISO[lower];
  for (const [iso, de] of Object.entries(COUNTRY_NAME_DE)) {
    if (de.toLowerCase() === lower) return iso;
  }
  return englishNameIso(lower);
}

/**
 * ISO 3166-1 alpha-2 from what a client or the passport OCR wrote as a
 * country or nationality: an alpha-2 or MRZ alpha-3 code, an English or
 * German country name, or an English nationality ("Indian"). Official
 * long forms ("Republic of the Philippines") are reduced first.
 */
export function countryIso(value: string | null | undefined): string | null {
  const v = (value ?? '').trim();
  if (!v) return null;
  const direct = lookupCountry(v);
  if (direct) return direct;
  const reduced = v
    .replace(
      /^(the\s+)?((federal|islamic|democratic|socialist|people's|united)\s+)*(republic|kingdom|state|commonwealth)\s+of\s+(the\s+)?/i,
      ''
    )
    .replace(/\s*\(.*\)\s*$/, '')
    .replace(/\s+(citizen|national)$/i, '');
  return reduced && reduced !== v ? lookupCountry(reduced) : null;
}

/**
 * German country name for the firm's copy screen ("Indien", "Brasilien"):
 * the DRV register's name, else the ICU name, else the stored value.
 */
export function countryNameDe(value: string | null | undefined): string | null {
  const v = (value ?? '').trim();
  if (!v) return null;
  const iso = countryIso(v);
  if (!iso) return v;
  if (COUNTRY_NAME_DE[iso]) return COUNTRY_NAME_DE[iso];
  try {
    const name = new Intl.DisplayNames(['de'], { type: 'region' }).of(iso);
    return name && name !== iso ? name : v;
  } catch {
    return v;
  }
}

/** YYYY-MM-DD → DD.MM.YYYY; anything else passes through. */
function dateDe(value: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? '');
  return m ? `${m[3]}.${m[2]}.${m[1]}` : (value ?? null);
}

export interface CopyField {
  key: string;
  label: string;
  value: string | null;
}

export interface CopyFieldsInput {
  firstName: string | null;
  lastName: string | null;
  currentAddressLine1: string | null;
  currentAddressLine2: string | null;
  currentPostalCode: string | null;
  currentCity: string | null;
  currentCountry: string | null;
  dateOfBirth: string | null;
  nationality: string | null;
  moveOutDate: string | null;
  lawFirmRef: string | null;
  /** VSNR for DRV cases, contract number for bAV (claims.caseIdentifier). */
  identifier: { label: string; value: string | null } | null;
  /** Where a DRV refund is posted; undefined for other case types. */
  carrier?: { name: string | null; address: string | null };
}

/**
 * Copy fields of the firm's case screen, in the order the owner set on
 * 20 Oct 2026 and the launch handover (ch. 11): first name, last name, street, house number, postal code,
 * city, country (German), then the remaining case data. Street and house
 * number are split from the stored address line; an address supplement
 * (line 2) follows the house number only when the client gave one.
 */
export function caseCopyFields(c: CopyFieldsInput): {
  address: CopyField[];
  details: CopyField[];
  german: CopyField[];
} {
  const split = c.currentAddressLine1
    ? splitStreetHouseNumber(c.currentAddressLine1)
    : { street: '', houseNumber: '' };
  const address: CopyField[] = [
    { key: 'firstName', label: 'Vorname', value: c.firstName },
    { key: 'lastName', label: 'Nachname', value: c.lastName },
    { key: 'street', label: 'Straße', value: split.street || null },
    {
      key: 'houseNumber',
      label: 'Hausnummer',
      value: split.houseNumber || null,
    },
    ...(c.currentAddressLine2?.trim()
      ? [
          {
            key: 'addressSupplement',
            label: 'Adresszusatz',
            value: c.currentAddressLine2.trim(),
          },
        ]
      : []),
    { key: 'postalCode', label: 'PLZ', value: c.currentPostalCode },
    { key: 'city', label: 'Ort', value: c.currentCity },
    {
      key: 'country',
      label: 'Land',
      value: countryNameDe(c.currentCountry),
    },
  ];
  const details: CopyField[] = [
    {
      key: 'dateOfBirth',
      label: 'Geburtsdatum',
      value: dateDe(c.dateOfBirth),
    },
    {
      key: 'nationality',
      label: 'Staatsangehörigkeit',
      value: countryNameDe(c.nationality),
    },
    ...(c.identifier
      ? [
          {
            key: 'identifier',
            label: c.identifier.label,
            value: c.identifier.value,
          },
        ]
      : []),
    ...(c.carrier
      ? [
          {
            key: 'carrier',
            label: 'Zuständiger Rentenversicherungsträger',
            value: c.carrier.name,
          },
          {
            key: 'carrierAddress',
            label: 'Versandanschrift',
            value: c.carrier.address,
          },
        ]
      : []),
  ];
  const german: CopyField[] = [
    {
      key: 'leftGermany',
      label: 'Wegzug aus Deutschland',
      value: dateDe(c.moveOutDate),
    },
    { key: 'aktenzeichen', label: 'Aktenzeichen', value: c.lawFirmRef },
  ];
  return { address, details, german };
}

const SEXES: readonly Sex[] = ['male', 'female', 'none', 'diverse'];

export interface DrvPackMapping {
  client: PackClient | null;
  citizenshipIso: string | null;
  residenceIso: string | null;
  /** Human labels of what has to be collected before the pack can be built. */
  missing: string[];
}

/** Builds the DRV pack client from a claim row, or lists what is missing. */
export function drvPackClientFromClaim(c: DrvClaimFields): DrvPackMapping {
  if (c.claimType === 'surviving_spouse' && c.survivorPack)
    return survivorPackMapping(c);
  const missing: string[] = [];
  const need = (label: string, v: string | number | null | undefined) => {
    if (v === null || v === undefined || String(v).trim() === '')
      missing.push(label);
  };
  need('first name', c.firstName);
  need('last name', c.lastName);
  need('date of birth', c.dateOfBirth);
  // Ops can let the pack go without one (claims.vsnr_waived_at): the
  // forms leave the field empty and the letters say "nicht bekannt".
  if (!c.vsnrWaivedAt) need('insurance number (VSNR)', c.vsnr);
  // Rows filled before the wizard checked the format (migration 0037).
  if (c.vsnr && !/^\d{8}[A-Z]\d{3}$/.test(c.vsnr.replace(/\s+/g, '')))
    missing.push('insurance number (VSNR) in the format 12345678A123');
  need('sex', c.sex);
  need('nationality', c.nationality);
  need('place of birth', c.placeOfBirth);
  need('current street', c.currentAddressLine1);
  need('current postal code', c.currentPostalCode);
  need('current city', c.currentCity);
  need('current country', c.currentCountry);
  need('date of leaving Germany', c.moveOutDate);
  need('last German address', c.germanStreet && c.germanCity ? 'ok' : null);
  need('passport number', c.passportNumber);
  need('German contribution months', c.germanContributionMonths);
  // Surviving spouse: the late spouse is the insured person (V0901 1.2,
  // sections 3 and 9), the applicant fills the A1002, and the pack has no
  // Rückantwort or Willenserklärung (Johannes, 17 Dec 2026). The pack
  // builds it only while the setting "survivor packs" is on (above);
  // otherwise ops prepare the survivor pack by hand.
  if (c.claimType === 'surviving_spouse')
    missing.push(
      'survivor pack (V0901 1.2 with the late spouse as insured person) is not automated yet'
    );

  const citizenshipIso = countryIso(c.nationality);
  const residenceIso = countryIso(c.currentCountry);
  if (c.nationality && !citizenshipIso)
    missing.push('nationality as a recognised country');
  if (c.currentCountry && !residenceIso)
    missing.push('current country as a recognised country');
  if (c.sex && !SEXES.includes(c.sex as Sex))
    missing.push('sex (male/female/none/diverse)');

  if (missing.length)
    return { client: null, citizenshipIso, residenceIso, missing };

  const client: PackClient = {
    vsnr: c.vsnr ?? '',
    lastName: c.lastName!,
    firstName: c.firstName!,
    birthName: c.birthName,
    formerNames: c.formerNames ?? null,
    dateOfBirth: c.dateOfBirth!,
    sex: c.sex as Sex,
    citizenshipLabel: c.nationality!,
    citizenshipIso: citizenshipIso!,
    placeOfBirth: c.placeOfBirth!,
    street: c.currentAddressLine1!,
    addressExtra: c.currentAddressLine2,
    postalCode: c.currentPostalCode!,
    city: c.currentCity!,
    countryLabel: COUNTRY_NAME_DE[residenceIso!] ?? c.currentCountry!,
    residenceIso: residenceIso!,
    phone: c.phone,
    dateLeftGermany: c.moveOutDate!,
    lastGermanAddress: [
      c.germanStreet,
      [c.germanPostalCode, c.germanCity].filter(Boolean).join(' '),
    ]
      .filter(Boolean)
      .join(', '),
    passportNumber: c.passportNumber!,
    passportIssueDate: c.passportIssueDate ?? null,
    passportExpiryDate: c.passportExpiryDate ?? null,
    nationalityDe: countryNameDe(citizenshipIso),
    germanContributionMonths: c.germanContributionMonths!,
    v0901Answers: sanitizeV0901Overrides(c.v0901Answers) ?? null,
  };
  return { client, citizenshipIso, residenceIso, missing: [] };
}

/** The client's confirmed bank record as stored on the claim. */
export function clientBankFromClaim(c: DrvClaimFields): ClientBankAccount {
  return {
    accountHolderName: c.accountHolderName ?? null,
    bankName: c.bankName ?? null,
    iban: c.iban ?? null,
    swiftBic: c.swiftBic ?? null,
    accountNumber: c.accountNumber ?? null,
    bsb: c.bsb ?? null,
    bankRoutingCode: c.bankRoutingCode ?? null,
    bankRoutingLabel: c.bankRoutingCode
      ? routingLabelFor(c.requestedCurrency || c.preferredCurrency)
      : null,
    bankStreet: c.bankStreet ?? null,
    bankCity: c.bankCity ?? null,
    bankPostalCode: c.bankPostalCode ?? null,
    bankCountry: c.bankCountry ?? null,
  };
}

export interface DrvDirectPackMapping extends DrvPackMapping {
  bank: ClientBankAccount;
  bankMapping: V0901BankMapping;
}

/**
 * Direct route: the pack client plus the client's own bank account for
 * V0901 section 11. Missing bank data is listed like any other missing
 * field — the pack is not built, there is no firm/escrow fallback.
 */
export function drvDirectPackClientFromClaim(
  c: DrvClaimFields
): DrvDirectPackMapping {
  const base = drvPackClientFromClaim(c);
  const bank = clientBankFromClaim(c);
  const name = [c.firstName, c.lastName].filter(Boolean).join(' ');
  const bankMapping = mapV0901Bank(bank, name || null);
  const missing = [
    ...base.missing,
    ...bankMapping.missing.map((m) => `bank: ${m}`),
  ];
  return {
    ...base,
    client: missing.length ? null : base.client,
    missing,
    bank,
    bankMapping,
  };
}

/** S3 key of a frozen pack: one per generation, never overwritten. */
export function submissionPackKey(claimId: string, generatedAt: Date): string {
  return `claims/${claimId}/submission-pack/${generatedAt.toISOString().replace(/[:.]/g, '-')}.pdf`;
}

/** Whether attachmentAsPdf can take the file into a pack. */
export const attachmentUsable = (fileType: string): boolean =>
  /pdf|png|jpe?g/i.test(fileType);

/** One PDF of several; null of none. */
export async function joinPdfs(
  parts: Uint8Array[]
): Promise<Uint8Array | null> {
  if (parts.length < 2) return parts[0] ?? null;
  const out = await PDFDocument.create();
  for (const part of parts) {
    const doc = await PDFDocument.load(part);
    const pages = await out.copyPages(doc, doc.getPageIndices());
    pages.forEach((page) => out.addPage(page));
  }
  return out.save();
}

/** Wraps an uploaded image (passport photo, payslip scan) into a one-page A4 PDF; PDFs pass through. */
export async function attachmentAsPdf(
  bytes: Uint8Array,
  fileType: string
): Promise<Uint8Array | null> {
  const type = fileType.toLowerCase();
  if (type.includes('pdf')) return bytes;
  if (type.includes('png') || type.includes('jpg') || type.includes('jpeg')) {
    const doc = await PDFDocument.create();
    await appendImageAsA4Page(
      doc,
      bytes,
      type.includes('png') ? 'image/png' : 'image/jpeg'
    );
    return doc.save();
  }
  return null;
}
