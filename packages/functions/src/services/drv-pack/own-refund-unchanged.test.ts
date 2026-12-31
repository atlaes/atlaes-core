/**
 * An own-refund pack comes out byte for byte as before the survivor packs
 * (launch task 182). The checksums were taken from the commit before them,
 * with the clock and the random font names fixed. A deliberate change of
 * the own-refund pack changes them: print the new ones and look at the PDF.
 */
import { createHash } from 'crypto';
import { PDFDocument } from 'pdf-lib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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
  const sha = (v: Uint8Array | string) =>
    createHash('sha256').update(v).digest('hex').slice(0, 32);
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
