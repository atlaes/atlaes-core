import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { sampleClient } from './fixtures';
import {
  AKTENZEICHEN_CUT_WARNING,
  buildSubmissionPack,
  CERTIFIED_A1002_MISSING_WARNING,
  recipientFromResolution,
  replyTypeFor,
} from './pack';
import { resolveCarrier, resolveCarrierForPack } from './resolve-carrier';

async function onePagePdf(text: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 300]);
  page.drawText(text, {
    x: 20,
    y: 150,
    size: 20,
    font: await doc.embedFont(StandardFonts.Helvetica),
  });
  return doc.save();
}

describe('replyTypeFor', () => {
  it('follows the owner rule', () => {
    expect(replyTypeFor('IN', 12)).toBe('rueckantwort'); // contracting state
    expect(replyTypeFor('CN', 72)).toBe('willenserklaerung'); // non-contracting, 60+
    expect(replyTypeFor('CN', 24)).toBe('none');
  });
});

describe('recipientFromResolution', () => {
  it('marks liaison offices as Verbindungsstelle', () => {
    const res = resolveCarrier({
      lastOffice: 'UNKNOWN',
      vsnr: null,
      citizenship: 'AU',
      residence: 'AU',
    });
    const r = recipientFromResolution(res);
    expect(r.verbindungsstelleCountryDe).toBe('Australien');
    expect(r.mailingAddress.length).toBeGreaterThan(0);
  });

  it('throws when unresolved', () => {
    const res = resolveCarrier({
      lastOffice: 'UNKNOWN',
      vsnr: null,
      citizenship: 'ZZ',
      residence: 'ZZ',
    });
    expect(() => recipientFromResolution(res)).toThrow(/unresolved/);
  });
});

describe('buildSubmissionPack', () => {
  it('merges the DRV refund pack in print order with a matching Anlagen list', async () => {
    const resolution = resolveCarrier({
      lastOffice: 'UNKNOWN',
      vsnr: sampleClient.vsnr,
      citizenship: 'IN',
      residence: 'IN',
    });
    const pack = await buildSubmissionPack({
      aktenzeichen: '06152-26',
      date: new Date(2026, 8, 21),
      client: sampleClient,
      resolution,
      payslipPdf: await onePagePdf('payslip'),
      idCopyPdf: await onePagePdf('passport'),
      certifiedA1002Pdf: await onePagePdf('certified A1002'),
    });
    const keys = pack.manifest.documents.map((d) => d.key);
    expect(keys).toEqual([
      'cover',
      'v0901',
      'a1310',
      'poa',
      'a1002',
      'reply',
      'payslip',
      'id',
    ]);
    expect(pack.manifest.anlagen).toEqual([
      'Zahlungserklärung (A1310)',
      'Lebensbescheinigung',
      'Rückantwort',
      'Kopie des Reisepasses',
      'eine auf uns lautende Vollmacht',
    ]);
    expect(pack.manifest.a1002Language).toBe('en');
    expect(pack.manifest.documents.find((d) => d.key === 'a1002')?.label).toBe(
      'A1002 Lebensbescheinigung (beglaubigt)'
    );
    expect(pack.manifest.replyType).toBe('rueckantwort');
    const doc = await PDFDocument.load(pack.pdf);
    expect(doc.getPageCount()).toBe(pack.manifest.totalPages);
    expect(pack.manifest.totalPages).toBe(1 + 14 + 2 + 1 + 1 + 1 + 1 + 1);
    // Attached copies are normalised to A4
    const last = doc.getPage(doc.getPageCount() - 1).getSize();
    expect(Math.round(last.width)).toBe(595);
    expect(pack.manifest.warnings).toEqual([]);
  });

  it('flags an Aktenzeichen that the V0901 has no room for', async () => {
    const build = (aktenzeichen: string) =>
      buildSubmissionPack({
        aktenzeichen,
        date: new Date(2026, 8, 21),
        client: sampleClient,
        resolution: resolveCarrier({
          lastOffice: 'UNKNOWN',
          vsnr: sampleClient.vsnr,
          citizenship: 'IN',
          residence: 'IN',
        }),
      });
    expect((await build('W'.repeat(100))).manifest.warnings).not.toContain(
      AKTENZEICHEN_CUT_WARNING
    );
    expect(
      (await build(`${'W'.repeat(15)} `.repeat(6).trim())).manifest.warnings
    ).toContain(AKTENZEICHEN_CUT_WARNING);
  });

  it('drops the reply for a short non-contracting record and warns about a missing ID', async () => {
    const resolution = resolveCarrier({
      lastOffice: 'UNKNOWN',
      vsnr: '13 010185 M 007',
      citizenship: 'CN',
      residence: 'CN',
    });
    const pack = await buildSubmissionPack({
      aktenzeichen: '06153-26',
      date: new Date(),
      client: {
        ...sampleClient,
        citizenshipIso: 'CN',
        citizenshipLabel: 'chinesisch',
        residenceIso: 'CN',
        countryLabel: 'China',
        germanContributionMonths: 20,
      },
      resolution,
      includeLebensbescheinigung: false,
    });
    expect(pack.manifest.replyType).toBe('none');
    expect(pack.manifest.documents.map((d) => d.key)).toEqual([
      'cover',
      'v0901',
      'a1310',
      'poa',
    ]);
    expect(pack.manifest.anlagen).not.toContain('Rückantwort');
    expect(pack.manifest.anlagen).not.toContain('Lebensbescheinigung');
    expect(pack.manifest.warnings.some((w) => w.includes('ID copy'))).toBe(
      true
    );
  });

  it('fills the Portuguese A1002 for a client living in Brazil', async () => {
    const resolution = resolveCarrier({
      lastOffice: 'UNKNOWN',
      vsnr: sampleClient.vsnr,
      citizenship: 'BR',
      residence: 'BR',
    });
    const pack = await buildSubmissionPack({
      aktenzeichen: '06155-26',
      date: new Date(),
      client: {
        ...sampleClient,
        citizenshipIso: 'BR',
        residenceIso: 'BR',
        countryLabel: 'Brasilien',
      },
      resolution,
    });
    expect(pack.manifest.a1002Language).toBe('pg');
    expect(pack.manifest.documents.map((d) => d.key)).toContain('a1002');
    expect(
      pack.manifest.warnings.some((w) => w.includes('enclosed blank'))
    ).toBe(false);
  });

  it('encloses the certified A1002 upload, not the pre-filled download', async () => {
    const resolution = resolveCarrier({
      lastOffice: 'UNKNOWN',
      vsnr: sampleClient.vsnr,
      citizenship: 'IN',
      residence: 'IN',
    });
    const base = {
      aktenzeichen: '06156-26',
      date: new Date(),
      client: sampleClient,
      resolution,
      idCopyPdf: await onePagePdf('passport'),
    };
    const certified = await onePagePdf('certified A1002');
    const withUpload = await buildSubmissionPack({
      ...base,
      certifiedA1002Pdf: certified,
    });
    const without = await buildSubmissionPack(base);

    const a1002 = (p: typeof without) =>
      p.manifest.documents.find((d) => d.key === 'a1002');
    // The upload is enclosed as is: one page, A4-normalised.
    expect(a1002(withUpload)?.pages).toBe(1);
    expect(withUpload.manifest.warnings).not.toContain(
      CERTIFIED_A1002_MISSING_WARNING
    );
    // Without it the pre-filled form is the fallback, and it is flagged.
    expect(a1002(without)?.label).toBe('A1002 Lebensbescheinigung (EN)');
    expect(without.manifest.warnings).toContain(
      CERTIFIED_A1002_MISSING_WARNING
    );
    // Both still list it on the cover letter.
    expect(withUpload.manifest.anlagen).toContain('Lebensbescheinigung');
  });

  it('builds every document without a VSNR (ops waiver)', async () => {
    for (const [citizenshipIso, residenceIso, months] of [
      ['NG', 'AE', 20],
      ['CN', 'MX', 61],
    ] as const) {
      const resolution = resolveCarrierForPack({
        lastOffice: 'UNKNOWN',
        vsnr: '',
        citizenship: citizenshipIso,
        residence: residenceIso,
      });
      const pack = await buildSubmissionPack({
        aktenzeichen: '06155-26',
        date: new Date(),
        client: {
          ...sampleClient,
          vsnr: '',
          citizenshipIso,
          residenceIso,
          germanContributionMonths: months,
        },
        resolution,
      });
      expect(pack.manifest.documents.length).toBeGreaterThan(3);
      if (citizenshipIso === 'NG') expect(resolution.rule).toBe('no_vsnr_bund');
    }
  });

  it('uses the Willenserklärung and Spanish A1002 when the rules say so', async () => {
    const resolution = resolveCarrier({
      lastOffice: 'UNKNOWN',
      vsnr: '13 010185 M 007',
      citizenship: 'CN',
      residence: 'MX',
    });
    const pack = await buildSubmissionPack({
      aktenzeichen: '06154-26',
      date: new Date(),
      client: {
        ...sampleClient,
        citizenshipIso: 'CN',
        residenceIso: 'MX',
        countryLabel: 'Mexiko',
        germanContributionMonths: 61,
      },
      resolution,
      abmeldebestaetigungPdf: await onePagePdf('Abmeldung'),
      extraDocuments: [
        { label: 'Versicherungsverlauf', pdf: await onePagePdf('Verlauf') },
      ],
    });
    expect(pack.manifest.replyType).toBe('willenserklaerung');
    expect(pack.manifest.a1002Language).toBe('sp');
    expect(pack.manifest.anlagen).toEqual([
      'Zahlungserklärung (A1310)',
      'Lebensbescheinigung',
      'Abmeldebestätigung',
      'Rückantwort',
      'Kopie des Reisepasses',
      'eine auf uns lautende Vollmacht',
      'Versicherungsverlauf',
    ]);
    expect(pack.manifest.documents.map((d) => d.key)).toEqual([
      'cover',
      'v0901',
      'a1310',
      'poa',
      'a1002',
      'reply',
      'abmeldung',
      'extra-1',
    ]);
  });
});
