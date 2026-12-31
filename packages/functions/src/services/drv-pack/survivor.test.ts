/** The pack of a surviving spouse (launch task 182): who stands where. */
import { PDFDocument, PDFName } from 'pdf-lib';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  packDataWords,
  survivorPackLine,
} from '../../../../../apps/admin/lib/survivor-pack-rules';
import { drvPackClientFromClaim, type DrvClaimFields } from '../law-firm-pack';
import { loadGprAsset } from './assets';
import { buildSubmissionPack, type PackAttachment } from './pack';
import { resolveCarrierForPack } from './resolve-carrier';
import { survivorAnswersOf, survivorContent } from './survivor';
import { fillV0901Fields } from './v0901-form';

const claim: DrvClaimFields = {
  claimType: 'surviving_spouse',
  survivorPack: true,
  firstName: 'Asha',
  lastName: 'Specimen',
  dateOfBirth: '1990-03-12',
  nationality: 'IN',
  placeOfBirth: 'Pune',
  passportNumber: 'X0000000',
  currentAddressLine1: '1 Example Road',
  currentAddressLine2: null,
  currentCity: 'Pune',
  currentPostalCode: '411001',
  currentCountry: 'IN',
  germanStreet: 'Musterstraße 1',
  germanPostalCode: '10115',
  germanCity: 'Berlin',
  moveOutDate: '2023-01-31',
  vsnr: '65200585M512',
  sex: 'female',
  birthName: 'Beispiel',
  phone: '+91 00 0000 0000',
  germanContributionMonths: null,
  v0901Answers: { survivor: { maritalStatus: 'Test', otherSurvivors: false } },
  lateSpouse: {
    firstName: 'Ravi',
    lastName: 'Muster',
    birthName: 'Vorher',
    formerNames: 'Davor',
    dateOfBirth: '1985-05-20',
    placeOfBirth: 'Mumbai',
    nationality: 'IN',
    gender: 'male',
    dateOfDeath: '2025-08-09',
    causeOfDeath: 'Test cause',
    deathFromAccident: false,
    svNummer: '65 200585 M 512',
  },
};
type Extra = Omit<Partial<DrvClaimFields>, 'lateSpouse'> & {
  lateSpouse?: Partial<NonNullable<DrvClaimFields['lateSpouse']>>;
};
const mapped = (extra: Extra = {}) =>
  drvPackClientFromClaim({
    ...claim,
    ...extra,
    lateSpouse: { ...claim.lateSpouse, ...extra.lateSpouse },
  });

let file: Uint8Array;
beforeAll(async () => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 300]).drawSquare({ x: 10, y: 10, size: 50 });
  file = await doc.save();
});
async function pack(extra: Extra = {}, extraDocuments?: PackAttachment[]) {
  const { client } = mapped(extra);
  return buildSubmissionPack({
    aktenzeichen: 'AZ-1',
    date: new Date('2026-12-01T10:00:00Z'),
    client: client!,
    resolution: resolveCarrierForPack({
      lastOffice: 'UNKNOWN',
      vsnr: client!.vsnr,
      citizenship: 'IN',
      residence: 'IN',
    }),
    certifiedA1002Pdf: file,
    idCopyPdf: file,
    extraDocuments,
  });
}

/** The V0901 with its fields still readable. */
async function form(extra: Extra = {}) {
  const c = mapped(extra).client!;
  const doc = await PDFDocument.load(loadGprAsset('v0901'));
  fillV0901Fields(doc, {
    ...c,
    citizenship: c.citizenshipLabel,
    postalCodeCity: `${c.postalCode} ${c.city}`,
    country: c.countryLabel,
    aktenzeichen: 'AZ-1',
    date: new Date('2026-12-01T10:00:00Z'),
  });
  const f = doc.getForm();
  return {
    text: (name: string) => f.getTextField(name).getText() ?? '',
    box: (name: string) =>
      (
        f.getCheckBox(name).acroField.dict.get(PDFName.of('V')) as
          | PDFName
          | undefined
      )?.decodeText() ?? 'Off',
  };
}

describe('the claim', () => {
  it('is prepared by hand without the flag', () => {
    const r = mapped({ survivorPack: undefined });
    expect(r.client).toBeNull();
    expect(r.missing.join()).toMatch(/survivor pack .*not automated/);
  });

  it('is complete without the contribution months and the leave date', () => {
    expect(mapped({ moveOutDate: null }).missing).toEqual([]);
    expect(mapped().missing).toEqual([]);
  });

  it.each([
    ['firstName', 'first name'],
    ['lastName', 'last name'],
    ['dateOfBirth', 'date of birth'],
    ['placeOfBirth', 'place of birth'],
    ['nationality', 'nationality'],
    ['gender', 'sex'],
    ['dateOfDeath', 'date of death'],
    ['causeOfDeath', 'cause of death'],
    ['deathFromAccident', 'accident'],
  ])('needs the late spouse’s %s', (field, words) => {
    const r = mapped({ lateSpouse: { [field]: undefined } });
    expect(r.client).toBeNull();
    expect(r.missing).toEqual([
      expect.stringMatching(new RegExp(`^late spouse: .*${words}`)),
    ]);
  });

  it('names whose insurance number and address are missing', () => {
    expect(mapped({ vsnr: null, germanStreet: null }).missing).toEqual([
      expect.stringMatching(/^late spouse: insurance number/),
      expect.stringMatching(/^late spouse: last German address/),
    ]);
  });

  it('does not ask for a cause the client does not know', () => {
    const r = mapped({
      lateSpouse: { causeOfDeath: 'typed before', causeUnknown: true },
    });
    expect(r.missing).toEqual([]);
    expect(r.client!.survivor!.causeOfDeath).toBeNull();
  });

  it('takes the late spouse’s nationality for the office', () => {
    const r = mapped({ nationality: 'GR', vsnr: '12200585M512' });
    expect(r.citizenshipIso).toBe('IN');
    expect(r.client!.citizenshipIso).toBe('GR');
    expect(r.client!.survivor!.notes.join()).toMatch(/another office/);
    expect(mapped().client!.survivor!.notes).toEqual([]);
  });

  it('points out a number that may be someone else’s', () => {
    expect(
      mapped({ vsnr: '65120390S512' }).client!.survivor!.notes.join()
    ).toMatch(/differs from the one the client gave/);
    expect(
      mapped({
        svNummer: '65200585M512',
        lateSpouse: { svNummer: undefined },
      }).client!.survivor!.notes.join()
    ).toMatch(/entered as the client’s own/);
  });

  it('counts the late spouse as content for a survivor only', () => {
    const { lateSpouse } = claim;
    expect(survivorContent({ claimType: null, lateSpouse })).toEqual({});
    expect(survivorContent(claim)).toEqual({ lateSpouse });
    expect(survivorAnswersOf(null)).toEqual({});
  });
});

describe('V0901', () => {
  it('ticks 1.2 and puts the late spouse in section 2', async () => {
    const f = await form();
    expect(f.box('AW_ANTRAGSART_1')).toMatch(/^Erstattung an Witwen/);
    expect(f.text('Q_PAF_Vers_Name')).toBe('Muster');
    expect(f.text('Q_PAF_Vers_Vorname')).toBe('Ravi');
    expect(f.text('Q_PAF_Vers_GebName')).toBe('Vorher');
    expect(f.text('X_PAF_Vers_FrNamen')).toBe('Davor');
    expect(f.text('Q_PAF_Vers_GebDat_trim')).toBe('20051985');
    expect(f.text('Q_PAF_Vers_GebOrt')).toBe('Mumbai');
    expect(f.box('Q_PAF_Vers_Geschlecht')).toBe('Männlich');
    for (const empty of [
      'Q_PAF_Vers_Straße_Postfach',
      'Q_PAF_Vers_Ort',
      'Q_PAF_Vers_Land',
      'TEL_1',
    ])
      expect(f.text(empty), empty).toBe('');
  });

  it('puts the client in section 3 and the death in section 9', async () => {
    const f = await form();
    expect(f.text('Q_PAF_Ber_Name_HIRT')).toBe('Specimen');
    expect(f.text('Q_PAF_Ber_Vorname_HIRT')).toBe('Asha');
    expect(f.text('Q_PAF_Ber_GebDat_HIRT_trim')).toBe('12031990');
    expect(f.text('Q_PAF_Ber_Straße_Postfach_HIRT')).toBe('1 Example Road');
    expect(f.text('HINT_FAMILIENSTAND_1')).toBe('Test');
    expect(f.box('AW_GESCHLECHT_2')).toBe('weiblich');
    expect(f.box('AW_WEITERE_HINT_1')).toBe('nein');
    expect(f.text('Q_PAF_Vers_TDDT_trim')).toBe('09082025');
    expect(f.text('VERS_URSACHE_TOD_1')).toBe('Test cause');
    expect(f.box('AW_URSACHE_TOD_2')).toBe('nein');
    expect(f.box('AW_ANLAGEN_6')).not.toBe('Off');
    expect(f.box('AW_ANLAGEN_7')).not.toBe('Off');
  });

  it('leaves empty what nobody told us', async () => {
    const f = await form({
      v0901Answers: null,
      moveOutDate: null,
      lateSpouse: { gender: 'other', causeUnknown: true },
    });
    expect(f.box('Q_PAF_Vers_Geschlecht')).toBe('Off');
    expect(f.box('AW_WEITERE_HINT_1')).toBe('Off');
    expect(f.text('HINT_FAMILIENSTAND_1')).toBe('');
    expect(f.text('VERS_URSACHE_TOD_1')).toBe('');
  });
});

describe('the pack', () => {
  it('has the certificates, no reply form, and says what is open', async () => {
    const { manifest } = await pack({ v0901Answers: null }, [
      { label: 'Sterbeurkunde', pdf: file },
    ]);
    expect(manifest.replyType).toBe('none');
    expect(manifest.anlagen.join()).toContain('Sterbeurkunde');
    const said = manifest.warnings.join('\n');
    expect(said).toContain('marital status is empty');
    expect(said).toContain('other survivors are not answered');
    expect(said).toContain('section 9.2');
  });

  it('says when the cause of death does not fit the line', async () => {
    const { manifest } = await pack({
      lateSpouse: { causeOfDeath: 'W'.repeat(120) },
    });
    expect(manifest.warnings.join()).toContain('too long for the form');
  });

  if (process.env.Y15_PDF)
    it('is written down to be looked at', async () => {
      const { writeFileSync } = await import('fs');
      const { pdf } = await pack({}, [
        { label: 'Sterbeurkunde', pdf: file },
        { label: 'Heiratsurkunde', pdf: file },
        {
          label: 'Kopie des Reisepasses der verstorbenen Person',
          pdf: file,
        },
      ]);
      writeFileSync(process.env.Y15_PDF!, pdf);
    });
});

describe('the admin words', () => {
  it('say whose data it is only when the pack is built here', () => {
    expect(packDataWords(true).vsnr).toMatch(/^Late spouse/);
    expect(packDataWords(false).vsnr).toBe('Insurance number (VSNR)');
    expect(packDataWords(undefined).note).toBeNull();
    expect(survivorPackLine(undefined)).toMatch(/by hand/);
    expect(survivorPackLine(false)).toMatch(/is built/);
  });
});
