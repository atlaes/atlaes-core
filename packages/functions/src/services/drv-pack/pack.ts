/**
 * DRV submission pack — ONE merged PDF in print order (platform brief
 * 2026-09-16): cover letter → V0901 → A1310 → PoA → A1002 → reply →
 * payslip copy → ID copy, plus any further case documents.
 *
 * Document set rules (client message 21 Sep 2026 + cover-letter spec §4):
 *  - A1002 language by residence (EN default, SP South America/Mexico
 *    except Brazil, PG Brazil/Mozambique)
 *  - reply: Rückantwort for contracting-state nationals; Willenserklärung
 *    (60+ months) for non-contracting nationals with ≥ 60 German months;
 *    nothing otherwise
 *  - Anlagen bullets list exactly what is enclosed; the V0901 stays in the
 *    body sentence and is never a bullet.
 *
 * The assembler is pure with respect to storage: callers pass already
 * loaded PDFs (payslip, ID, Abmeldebestätigung) and receive bytes plus a
 * manifest that the portal stores as the frozen submitted version.
 */

import { PDFDocument, StandardFonts } from 'pdf-lib';
import { appendPdfNormalizedToA4 } from '../claim-pdf/normalize-a4';
import {
  buildA1002,
  a1002LanguageForResidence,
  type A1002Language,
  type A1002Passport,
} from './a1002-form';
import { fillA1310 } from './a1310-form';
import {
  renderCoverLetter,
  type CoverLetterInput,
  type CoverLetterRecipient,
} from './cover-letter';
import { formatDateDe } from './acroform';
import { CONTRACTING_STATES, formatVsnr } from './register';
import type { CarrierResolution } from './resolve-carrier';
import { survivorCoverIntro } from './survivor-texts';
import { survivorWarnings, type SurvivorInsured } from './v0901-survivor';
import {
  appendRueckantwort,
  renderPoa,
  renderWillenserklaerung,
} from './simple-docs';
import {
  fillV0901,
  v0901Representative,
  type Sex,
  type V0901Defaults,
} from './v0901-form';

export type ReplyType = 'rueckantwort' | 'willenserklaerung' | 'none';

/** The V0901 has too little room; the cover letter has it in full. */
export const AKTENZEICHEN_CUT_WARNING =
  'The Aktenzeichen is too long for section 4 of the V0901 and is cut there ("…"); complete it by hand. The cover letter shows it in full.';

export const OWN_FORM_WARNING =
  'The application form was prepared by hand and is enclosed as it was uploaded. Check that it carries the Aktenzeichen and every signature it needs.';

/** The application form prepared by hand, with its short name. */
export interface ApplicationForm {
  name: string;
  pdf: Uint8Array;
}

export async function formByHand(pdf: Uint8Array): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  await appendPdfNormalizedToA4(doc, pdf);
  return doc;
}

export const CERTIFIED_A1002_MISSING_WARNING =
  'No certified A1002 uploaded by the client: the unsigned pre-filled form was enclosed instead. Do not submit before the certified copy is on file.';

export function replyTypeFor(
  citizenshipIso: string,
  germanContributionMonths: number
): ReplyType {
  if (CONTRACTING_STATES.has(citizenshipIso.toUpperCase()))
    return 'rueckantwort';
  if (germanContributionMonths >= 60) return 'willenserklaerung';
  return 'none';
}

export interface PackClient {
  vsnr: string;
  lastName: string;
  firstName: string;
  nameAffix?: string | null;
  namePrefix?: string | null;
  title?: string | null;
  birthName?: string | null;
  formerNames?: string | null;
  dateOfBirth: string; // YYYY-MM-DD
  sex: Sex;
  /** Citizenship as written on the form ("indisch"), plus ISO for rules. */
  citizenshipLabel: string;
  citizenshipIso: string;
  placeOfBirth: string;
  street: string;
  addressExtra?: string | null;
  postalCode: string;
  city: string;
  /** Country as written on the forms (e.g. "Indien" / "India"). */
  countryLabel: string;
  residenceIso: string;
  phone?: string | null;
  dateLeftGermany: string; // YYYY-MM-DD
  lastGermanAddress: string;
  passportNumber: string;
  /** Passport dates (YYYY-MM-DD) for A1002 Part B I; blank when unknown. */
  passportIssueDate?: string | null;
  passportExpiryDate?: string | null;
  /** Nationality in German for A1002 Part B II ("Indien"). */
  nationalityDe?: string | null;
  germanContributionMonths: number;
  /** PNG of the client's e-signature; omitted when signing on paper. */
  signaturePng?: Uint8Array | null;
  /**
   * When the client signed online. Client-signed documents (A1310 client
   * date, PoA, reply slip) carry this date; the pack date is the fallback.
   */
  signedAt?: Date | null;
  /** Per-case V0901 answer overrides set by ops (v0901-answers.ts). */
  v0901Answers?: Partial<V0901Defaults> | null;
  /**
   * Surviving spouse: the late spouse, who is the insured person. `vsnr`,
   * `dateLeftGermany` and `lastGermanAddress` are then theirs.
   */
  survivor?: SurvivorInsured | null;
}

/** A1002 Part B I/II from the pack client's passport data. */
export function a1002Passport(c: PackClient): A1002Passport {
  return {
    number: c.passportNumber,
    issuedOn: c.passportIssueDate,
    validUntil: c.passportExpiryDate,
    nationality: c.nationalityDe ?? null,
  };
}

/**
 * V0901 answers for the pack: the case's ops overrides (claims.v0901_answers)
 * over the annotated defaults; an explicit `v0901Defaults` wins over both.
 */
export function v0901DefaultsFor(input: PackInput): Partial<V0901Defaults> {
  return {
    ...(input.client.v0901Answers ?? {}),
    ...(input.v0901Defaults ?? {}),
  };
}

export interface PackAttachment {
  /** Anlagen bullet, e.g. "Versicherungsverlauf". */
  label: string;
  pdf: Uint8Array;
}

export interface PackInput {
  aktenzeichen: string;
  date: Date;
  client: PackClient;
  resolution: CarrierResolution;
  /** Lebensbescheinigung enclosed (default true; ops can drop per case). */
  includeLebensbescheinigung?: boolean;
  /**
   * The A1002 the client signed in front of the official and uploaded
   * (claim document role 'certified_id_form'). It is what the DRV needs;
   * the pre-filled form is only the client's download before
   * certification and is enclosed only when no certified copy is on file.
   */
  certifiedA1002Pdf?: Uint8Array | null;
  /** Prepared by hand; takes the place of the V0901 (manual-application). */
  applicationForm?: ApplicationForm | null;
  /**
   * Papers signed again after a correction of the client's identity
   * (services/identity-correction-state.ts). They replace the generated
   * ones; null: not on file yet, enclosed without the old signature.
   */
  renewed?: Partial<Record<'a1310' | 'poa' | 'reply', Uint8Array | null>>;
  /** Papers the client signed again online, with their own day. */
  signedOn?: Partial<Record<'a1310' | 'poa' | 'reply', Date>>;
  /** Deregistration certificate when on file. */
  abmeldebestaetigungPdf?: Uint8Array | null;
  payslipPdf?: Uint8Array | null;
  idCopyPdf?: Uint8Array | null;
  extraDocuments?: PackAttachment[];
  v0901Defaults?: Partial<V0901Defaults>;
  /** Override the computed reply document. */
  replyType?: ReplyType;
  /** Override the computed A1002 language. */
  a1002Language?: A1002Language;
  beA?: boolean;
}

export interface PackDocument {
  key: string;
  label: string;
  pages: number;
}

export interface PackManifest {
  /** Submission route the pack was built for (Via Vividius). */
  route?: 'law_firm';
  aktenzeichen: string;
  generatedAt: string;
  recipient: CoverLetterRecipient;
  anlagen: string[];
  documents: PackDocument[];
  a1002Language: A1002Language;
  replyType: ReplyType;
  totalPages: number;
  warnings: string[];
  /** The form prepared by hand, instead of the V0901 (record id). */
  ownFormId?: string;
  /** Two papers are crossed out; the firm puts the originals in. */
  paperOriginals?: boolean;
}

export interface SubmissionPack {
  pdf: Uint8Array;
  manifest: PackManifest;
}

export function recipientFromResolution(
  res: CarrierResolution,
  beA = false
): CoverLetterRecipient {
  if (!res.entry || !res.carrierName) {
    throw new Error(
      `Cannot build a pack without a resolved carrier (rule: ${res.rule})`
    );
  }
  return {
    carrierName: res.carrierName,
    mailingAddress: res.entry.mailingAddress,
    email: res.entry.email,
    beA,
    verbindungsstelleCountryDe: res.viaLiaison ? res.liaisonCountryDe : null,
  };
}

async function appendDoc(out: PDFDocument, src: PDFDocument): Promise<number> {
  const pages = await out.copyPages(src, src.getPageIndices());
  pages.forEach((p) => out.addPage(p));
  return pages.length;
}

async function appendBytes(
  out: PDFDocument,
  bytes: Uint8Array
): Promise<number> {
  const before = out.getPageCount();
  await appendPdfNormalizedToA4(out, bytes);
  return out.getPageCount() - before;
}

/** What decides which documents a pack has. */
export interface PackContents {
  includeLebensbescheinigung?: boolean;
  a1002Language: A1002Language;
  replyType: ReplyType;
  certifiedA1002: boolean;
  abmeldung: boolean;
  payslip: boolean;
  idCopy: boolean;
  /** Another form than the V0901, prepared by hand. */
  ownForm?: boolean;
  /** Its short name; not known while it is still to be prepared. */
  ownFormName?: string;
  extras?: string[];
}

/**
 * The documents of a pack in print order. The builder takes its names from
 * here, and the portal lists them before the pack is built.
 */
export function packDocumentsFor(
  c: PackContents
): Pick<PackDocument, 'key' | 'label'>[] {
  const docs = [
    { key: 'cover', label: 'Anschreiben' },
    {
      key: 'v0901',
      label: [
        c.ownForm ? c.ownFormName : 'V0901',
        'Antrag auf Beitragserstattung',
      ]
        .filter(Boolean)
        .join(' '),
    },
    { key: 'a1310', label: 'A1310 Zahlungserklärung' },
    { key: 'poa', label: 'Vollmacht' },
  ];
  if (c.includeLebensbescheinigung ?? true)
    docs.push({
      key: 'a1002',
      label: `A1002 Lebensbescheinigung (${
        c.certifiedA1002 ? 'beglaubigt' : c.a1002Language.toUpperCase()
      })`,
    });
  if (c.replyType !== 'none')
    docs.push({
      key: 'reply',
      label:
        c.replyType === 'rueckantwort'
          ? 'Rückantwort'
          : 'Willenserklärung zur Beitragserstattung (60+ Monate)',
    });
  if (c.abmeldung) docs.push({ key: 'abmeldung', label: 'Abmeldebestätigung' });
  if (c.payslip)
    docs.push({ key: 'payslip', label: 'Kopie Gehaltsabrechnung' });
  if (c.idCopy) docs.push({ key: 'id', label: 'Kopie des Reisepasses' });
  for (const [i, label] of (c.extras ?? []).entries())
    docs.push({ key: `extra-${i + 1}`, label });
  return docs;
}

export async function buildSubmissionPack(
  input: PackInput
): Promise<SubmissionPack> {
  const c = input.client;
  const warnings: string[] = [];
  const recipient = recipientFromResolution(input.resolution, input.beA);
  if (input.resolution.multiConnection)
    warnings.push(
      'Citizenship and residence point to different liaison offices; recipient was chosen by citizenship.'
    );
  if (input.resolution.implausiblePrefix)
    warnings.push('VSNR prefix looks implausible; check the insurance number.');

  const a1002Language =
    input.a1002Language ?? a1002LanguageForResidence(c.residenceIso);
  const replyType =
    input.replyType ??
    // No reply form in a survivor pack (Johannes, 17 Dec 2026).
    (c.survivor ? 'none' : undefined) ??
    replyTypeFor(c.citizenshipIso, c.germanContributionMonths);
  const includeLeben = input.includeLebensbescheinigung ?? true;

  // Anlagen in the order of the spec §4. The form is A1310: the client's
  // A1310 guide (v1.3, 8 Sep 2026) lists A1312/A1313/A3863 as retired, so
  // the enclosure carries the current number.
  const anlagen: string[] = ['Zahlungserklärung (A1310)'];
  if (includeLeben) anlagen.push('Lebensbescheinigung');
  if (input.abmeldebestaetigungPdf) anlagen.push('Abmeldebestätigung');
  if (replyType !== 'none') anlagen.push('Rückantwort');
  anlagen.push('Kopie des Reisepasses', 'eine auf uns lautende Vollmacht');
  for (const extra of input.extraDocuments ?? []) anlagen.push(extra.label);
  if (!input.idCopyPdf)
    warnings.push(
      'No ID copy attached although "Kopie des Reisepasses" is listed.'
    );

  const out = await PDFDocument.create();
  const documents: PackDocument[] = [];
  const planned = packDocumentsFor({
    includeLebensbescheinigung: includeLeben,
    a1002Language,
    replyType,
    certifiedA1002: !!input.certifiedA1002Pdf,
    abmeldung: !!input.abmeldebestaetigungPdf,
    payslip: !!input.payslipPdf,
    idCopy: !!input.idCopyPdf,
    ownForm: !!input.applicationForm,
    ownFormName: input.applicationForm?.name,
    extras: input.extraDocuments?.map((d) => d.label),
  });
  const add = async (key: string, pages: number) => {
    const doc = planned[documents.length];
    if (doc?.key !== key) throw new Error(`Pack order: unexpected ${key}`);
    documents.push({ ...doc, pages });
  };

  // 1 Cover letter
  const cover: CoverLetterInput = {
    recipient,
    ourRef: input.aktenzeichen,
    date: input.date,
    client: { lastName: c.lastName, firstName: c.firstName },
    vsnr: formatVsnr(c.vsnr),
    dateOfBirth: formatDateDe((c.survivor ?? c).dateOfBirth),
    anlagen,
    intro: c.survivor
      ? survivorCoverIntro({
          client: c,
          insured: c.survivor,
          dateOfBirth: formatDateDe(c.survivor.dateOfBirth),
          dateOfDeath: formatDateDe(c.survivor.dateOfDeath),
          vsnr: formatVsnr(c.vsnr),
          formName: input.applicationForm?.name,
        })
      : undefined,
    formName: input.applicationForm?.name,
  };
  await renderCoverLetter(out, cover);
  await add('cover', 1);

  // 2 V0901, or the form prepared by hand
  if (
    !input.applicationForm &&
    !v0901Representative(
      input.aktenzeichen,
      out.embedStandardFont(StandardFonts.Helvetica)
    ).complete
  )
    warnings.push(AKTENZEICHEN_CUT_WARNING);
  if (c.survivor)
    warnings.push(
      ...survivorWarnings(
        c.survivor,
        out.embedStandardFont(StandardFonts.Helvetica),
        { v0901: !input.applicationForm }
      )
    );
  if (input.applicationForm) warnings.push(OWN_FORM_WARNING);
  const v0901 = input.applicationForm
    ? await formByHand(input.applicationForm.pdf)
    : await fillV0901({
        vsnr: c.vsnr,
        lastName: c.lastName,
        firstName: c.firstName,
        nameAffix: c.nameAffix,
        namePrefix: c.namePrefix,
        title: c.title,
        birthName: c.birthName,
        formerNames: c.formerNames,
        dateOfBirth: c.dateOfBirth,
        sex: c.sex,
        citizenship: c.citizenshipLabel,
        placeOfBirth: c.placeOfBirth,
        street: c.street,
        addressExtra: c.addressExtra,
        postalCodeCity: `${c.postalCode} ${c.city}`,
        country: c.countryLabel,
        phone: c.phone,
        dateLeftGermany: c.dateLeftGermany,
        lastGermanAddress: c.lastGermanAddress,
        aktenzeichen: input.aktenzeichen,
        date: input.date,
        defaults: v0901DefaultsFor(input),
        survivor: c.survivor,
      });
  await add('v0901', await appendDoc(out, v0901));

  const clientDate = (paper: 'a1310' | 'poa' | 'reply') =>
    input.signedOn?.[paper] ?? c.signedAt ?? input.date;

  // 3 A1310
  const signatureOn = (paper: 'a1310' | 'poa' | 'reply') =>
    input.renewed && paper in input.renewed ? null : c.signaturePng;
  if (input.renewed?.a1310) {
    await add('a1310', await appendBytes(out, input.renewed.a1310));
  } else {
    const a1310 = await fillA1310({
      vsnr: c.vsnr,
      lastName: c.lastName,
      firstName: c.firstName,
      street: c.street,
      postalCodeCityCountry: `${c.postalCode} ${c.city}, ${c.countryLabel}`,
      date: input.date,
      clientDate: clientDate('a1310'),
      clientSignaturePng: signatureOn('a1310'),
    });
    await add('a1310', await appendDoc(out, a1310));
  }

  // 4 PoA
  if (input.renewed?.poa) {
    await add('poa', await appendBytes(out, input.renewed.poa));
  } else {
    const before = out.getPageCount();
    await renderPoa(out, {
      firstName: c.firstName,
      lastName: c.lastName,
      dateOfBirth: c.dateOfBirth,
      passportNumber: c.passportNumber,
      placeOfResidence: `${c.city}, ${c.countryLabel}`,
      date: clientDate('poa'),
      clientSignaturePng: signatureOn('poa'),
    });
    await add('poa', out.getPageCount() - before);
  }

  // 5 A1002: the certified copy the client uploaded; the pre-filled
  // download only as a fallback, flagged, when none is on file.
  if (includeLeben && input.certifiedA1002Pdf) {
    await add('a1002', await appendBytes(out, input.certifiedA1002Pdf));
  } else if (includeLeben) {
    warnings.push(CERTIFIED_A1002_MISSING_WARNING);
    const a1002 = await buildA1002({
      vsnr: c.vsnr,
      lastName: c.lastName,
      firstName: c.firstName,
      dateOfBirth: c.dateOfBirth,
      birthName: c.birthName,
      placeOfBirth: c.placeOfBirth,
      address: `${c.street}, ${c.postalCode} ${c.city}`,
      country: c.countryLabel,
      language: a1002Language,
      passport: a1002Passport(c),
    });
    if (a1002.manualFill)
      warnings.push(
        `A1002 (${a1002Language.toUpperCase()}) was enclosed blank; fill Part A by hand.`
      );
    await add('a1002', await appendDoc(out, a1002.doc));
  }

  // 6 Reply
  if (replyType !== 'none' && input.renewed?.reply) {
    await add('reply', await appendBytes(out, input.renewed.reply));
  } else if (replyType === 'rueckantwort') {
    const b = out.getPageCount();
    await appendRueckantwort(out, {
      vsnr: c.vsnr,
      city: c.city,
      date: clientDate('reply'),
      clientSignaturePng: signatureOn('reply'),
    });
    await add('reply', out.getPageCount() - b);
  } else if (replyType === 'willenserklaerung') {
    const b = out.getPageCount();
    await renderWillenserklaerung(out, {
      vsnr: c.vsnr,
      city: c.city,
      date: clientDate('reply'),
      clientSignaturePng: signatureOn('reply'),
    });
    await add('reply', out.getPageCount() - b);
  }

  // 7 Abmeldebestätigung · 8 payslip · 9 ID · 10 extras
  if (input.abmeldebestaetigungPdf)
    await add(
      'abmeldung',
      await appendBytes(out, input.abmeldebestaetigungPdf)
    );
  if (input.payslipPdf)
    await add('payslip', await appendBytes(out, input.payslipPdf));
  if (input.idCopyPdf) await add('id', await appendBytes(out, input.idCopyPdf));
  for (const [i, extra] of (input.extraDocuments ?? []).entries()) {
    await add(`extra-${i + 1}`, await appendBytes(out, extra.pdf));
  }

  out.setTitle(
    `DRV Beitragserstattung ${c.lastName}, ${c.firstName} – AZ ${input.aktenzeichen}`
  );
  out.setProducer('Atlaes GPR');
  const pdf = await out.save();
  return {
    pdf,
    manifest: {
      route: 'law_firm',
      aktenzeichen: input.aktenzeichen,
      generatedAt: new Date().toISOString(),
      recipient,
      anlagen,
      documents,
      a1002Language,
      replyType,
      totalPages: out.getPageCount(),
      warnings,
    },
  };
}
