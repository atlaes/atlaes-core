import { inflateSync } from 'zlib';
import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFRawStream } from 'pdf-lib';
import { loadGprAsset } from './assets';
import { sampleClient } from './fixtures';
import { originalPlaceholders, printSet } from './originals';
import { buildSubmissionPack } from './pack';
import { resolveCarrier } from './resolve-carrier';

const signed = {
  ...sampleClient,
  signaturePng: loadGprAsset('signature'),
  signedAt: new Date(2026, 7, 1),
};

/** Shown text of the whole file, hex strings decoded. */
async function content(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  let out = '';
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    if (!(o instanceof PDFRawStream)) continue;
    try {
      out += inflateSync(o.getContents()).toString('latin1');
    } catch {
      // Not a deflated content stream.
    }
  }
  return out.replace(/<([0-9A-Fa-f]+)>/g, (_, h) =>
    Buffer.from(h, 'hex').toString('latin1')
  );
}
const images = async (bytes: Uint8Array) =>
  [...(await PDFDocument.load(bytes)).context.enumerateIndirectObjects()]
    .map(([, o]) => o)
    .filter(
      (o) =>
        o instanceof PDFRawStream && String(o.dict).includes('/Subtype /Image')
    ).length;

describe('paper originals', () => {
  it('the print set has no signature and no date, only the papers asked for', async () => {
    const both = await printSet(signed, ['poa', 'payment'], 'AB12CD34');
    expect((await PDFDocument.load(both)).getPageCount()).toBe(3);
    const text = await content(both);
    expect(text).toContain('Priya Sharma');
    expect(text).toContain('Ref. AB12CD34');
    expect(text).toContain('____________________');
    expect(text).not.toContain('01.08.2026');
    const one = await printSet(signed, ['poa'], 'AB12CD34');
    expect((await PDFDocument.load(one)).getPageCount()).toBe(1);
    expect(await images(one)).toBe(0);
  });

  it('the pack carries them crossed out, everything else as before', async () => {
    const input = {
      aktenzeichen: 'AZ-1',
      date: new Date(2026, 8, 21),
      client: signed,
      resolution: resolveCarrier({
        lastOffice: 'UNKNOWN',
        vsnr: null,
        citizenship: 'AU',
        residence: 'AU',
      }),
      certifiedA1002Pdf: await printSet(signed, ['poa'], 'x'),
    };
    const usual = await buildSubmissionPack(input);
    const paper = await buildSubmissionPack({
      ...input,
      renewed: await originalPlaceholders(signed),
    });
    expect(paper.manifest.documents).toEqual(usual.manifest.documents);
    expect(paper.manifest.recipient.carrierName).toMatch(/Oldenburg-Bremen/);
    // The day the client signed online is on neither of the two papers.
    const days = async (b: Uint8Array) =>
      (await content(b)).split('01.08.2026').length;
    expect(await days(paper.pdf)).toBeLessThan(await days(usual.pdf));
  });
});
