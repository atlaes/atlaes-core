/**
 * An own-refund pack comes out byte for byte as before the survivor packs
 * (launch task 182). The checksums were taken from the commit before them,
 * with the clock and the random font names fixed. A deliberate change of
 * the own-refund pack changes them: print the new ones and look at the PDF.
 */
import { createHash } from 'crypto';
import { PDFDocument } from 'pdf-lib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { drvPackClientFromClaim } from '../law-firm-pack';
import { buildDirectSubmissionPack } from './direct-pack';
import { sampleClient } from './fixtures';
import { buildSubmissionPack, type PackInput } from './pack';
import { resolveCarrierForPack } from './resolve-carrier';

const NOW = new Date('2026-12-01T10:00:00Z');

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  let seed = 1;
  vi.spyOn(Math, 'random').mockImplementation(() => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const page = async (): Promise<Uint8Array> => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 300]).drawSquare({ x: 10, y: 10, size: 50 });
  return doc.save();
};

const sha = (v: Uint8Array | string) =>
  createHash('sha256').update(v).digest('hex').slice(0, 32);

async function checksum(
  client: Partial<PackInput['client']>,
  rest: (file: Uint8Array) => Partial<PackInput>
) {
  const c = { ...sampleClient, ...client };
  const { pdf, manifest } = await buildSubmissionPack({
    aktenzeichen: '06152-26',
    date: NOW,
    client: c,
    resolution: resolveCarrierForPack({
      lastOffice: 'UNKNOWN',
      vsnr: c.vsnr,
      citizenship: c.citizenshipIso,
      residence: c.residenceIso,
    }),
    ...rest(await page()),
  });
  return { pdf: sha(pdf), manifest: sha(JSON.stringify(manifest)) };
}

it('contracting state, every enclosure', async () => {
  expect(
    await checksum({}, (file) => ({
      certifiedA1002Pdf: file,
      abmeldebestaetigungPdf: file,
      payslipPdf: file,
      idCopyPdf: file,
      extraDocuments: [{ label: 'Versicherungsverlauf', pdf: file }],
    }))
  ).toMatchInlineSnapshot(`
    {
      "manifest": "c06c0f26b131a14d36f2cae3b0551f13",
      "pdf": "738cd6361903bd0a3fac853712feb54a",
    }
  `);
});

it('no agreement and 60 months, no insurance number, no uploads', async () => {
  expect(
    await checksum(
      {
        vsnr: '',
        citizenshipIso: 'ZA',
        citizenshipLabel: 'Südafrika',
        residenceIso: 'ZA',
        countryLabel: 'Südafrika',
        germanContributionMonths: 72,
        birthName: 'Beispiel',
        v0901Answers: { foreignContributions: true },
      },
      () => ({})
    )
  ).toMatchInlineSnapshot(`
    {
      "manifest": "2342f8ae6cd8464ce9dea510fd283df8",
      "pdf": "3e0325b352c4a2938db49a7b07529a3b",
    }
  `);
});

const PNG = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64'
  )
);
const signed = {
  signaturePng: PNG,
  signedAt: new Date('2026-11-20T10:00:00Z'),
};

it('signed; built again with a renewed paper; a very long Aktenzeichen', async () => {
  expect([
    await checksum(signed, (file) => ({ certifiedA1002Pdf: file })),
    await checksum(signed, (file) => ({
      aktenzeichen: '99999-27',
      date: new Date('2027-03-01T10:00:00Z'),
      renewed: { a1310: file },
      signedOn: { poa: new Date('2027-02-01T10:00:00Z') },
    })),
    await checksum(signed, () => ({ aktenzeichen: '06152-26/'.repeat(12) })),
  ]).toMatchInlineSnapshot(`
    [
      {
        "manifest": "e2e161444c8fd13e5e23d0e5c56f6a38",
        "pdf": "db940a2f19d41225a500cd7a9d3585c3",
      },
      {
        "manifest": "b784d3fef7b280ac42f8545d97005d7a",
        "pdf": "4d9dc3bf71dda81dacaf99ba82c8c9d6",
      },
      {
        "manifest": "7c855d6928dbeb1825008dcc1e49d3ff",
        "pdf": "2b0410cb9a7f7eaa8145434c1dd2eac6",
      },
    ]
  `);
});

it('the direct route, with a German and a foreign bank', async () => {
  const out = [];
  // Published example numbers.
  for (const iban of [
    'DE89370400440532013000',
    'FR1420041010050500013M02606',
  ]) {
    const { pdf, manifest } = await buildDirectSubmissionPack({
      date: NOW,
      client: { ...sampleClient, ...signed },
      bank: {
        iban,
        bic: 'TESTDEFFXXX',
        bankName: 'Specimen Bank',
        bankCity: 'Ort',
      },
      resolution: resolveCarrierForPack({
        lastOffice: 'UNKNOWN',
        vsnr: sampleClient.vsnr,
        citizenship: 'IN',
        residence: 'IN',
      }),
      postalAgent: {
        name: 'Test Agent',
        street: 'Musterweg 1',
        postalCode: '10115',
        city: 'Berlin',
        country: 'Deutschland',
      } as never,
      idCopyPdf: await page(),
    });
    out.push({ pdf: sha(pdf), manifest: sha(JSON.stringify(manifest)) });
  }
  expect(out).toMatchInlineSnapshot(`
    [
      {
        "manifest": "321aefc4d362ad8951c7cb97489bc40e",
        "pdf": "c61076b47530e36175540aefc9a6e918",
      },
      {
        "manifest": "8dfe2ef552adf67dd0b53ecb7694de6a",
        "pdf": "852b716a2d208a3f6c0228578c22cc2f",
      },
    ]
  `);
});

it('what a claim becomes in the pack, or what it lacks', () => {
  const claim = {
    firstName: 'Priya',
    lastName: 'Sharma',
    dateOfBirth: '1990-03-12',
    nationality: 'IN',
    sex: 'female',
    placeOfBirth: 'Pune',
    currentAddressLine1: '14 MG Road',
    currentCity: 'Pune',
    currentPostalCode: '411001',
    currentCountry: 'IN',
    germanStreet: 'Musterstraße 1',
    germanPostalCode: '10115',
    germanCity: 'Berlin',
    moveOutDate: '2024-06-30',
    vsnr: '65120390S512',
    passportNumber: 'X0000000',
    germanContributionMonths: 38,
  };
  const changes: object[] = [
    {},
    { vsnr: null, vsnrWaivedAt: NOW },
    { vsnr: null },
    { germanPostalCode: null },
    { moveOutDate: null, germanStreet: null },
    { nationality: 'TR', currentCountry: 'TR' },
    { v0901Answers: { foreignContributions: true }, birthName: 'Beispiel' },
    // Survivor packs switched off.
    { claimType: 'surviving_spouse', lateSpouse: { firstName: 'Ravi' } },
  ];
  expect(
    changes.map((c) =>
      sha(JSON.stringify(drvPackClientFromClaim({ ...claim, ...c } as never)))
    )
  ).toMatchInlineSnapshot(`
    [
      "c813ae96cb1d986a3a6bfd57e7accce2",
      "c7201d3937692128cb0e17d29139b83f",
      "38afa179d5bb3b4484f716fdbce69ba5",
      "96bc7b6d9520ddcda9cd720df5c2b3d0",
      "90e1cbd79b4b30acaca76c9b2a40f08e",
      "f4b4dd26e379afb42258dbd8d7e4e75e",
      "3889a21d6afd0cd351c93f4aa35cbbe6",
      "55743d0668d3815be0bcaf0aae4d88ec",
    ]
  `);
});
