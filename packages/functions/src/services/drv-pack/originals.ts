/**
 * The two papers a client signs by hand (launch handover ch. 03): the
 * power of attorney and the payment declaration, prefilled, without any
 * date or signature. The client prints them; in the firm's pack the same
 * pages stand crossed out until the originals replace them. No online
 * signature is ever passed in here.
 */
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { PAPERS, type PaperKey } from '../../utils/paper-originals-rules';
import { fillA1310Fields } from './a1310-form';
import { finalizeForm, setTextField } from './acroform';
import { loadGprAsset } from './assets';
import type { PackClient } from './pack';
import { renderPoa } from './simple-docs';

async function blankPaper(paper: PaperKey, c: PackClient) {
  if (paper === 'poa') {
    const doc = await PDFDocument.create();
    await renderPoa(doc, {
      firstName: c.firstName,
      lastName: c.lastName,
      dateOfBirth: c.dateOfBirth,
      passportNumber: c.passportNumber,
      placeOfResidence: `${c.city}, ${c.countryLabel}`,
      date: null,
    });
    return doc;
  }
  const doc = await PDFDocument.load(loadGprAsset('a1310'));
  fillA1310Fields(doc, {
    vsnr: c.vsnr,
    lastName: c.lastName,
    firstName: c.firstName,
    street: c.street,
    postalCodeCityCountry: `${c.postalCode} ${c.city}, ${c.countryLabel}`,
    date: new Date(),
  });
  // Both people date and sign it by hand: the client and the lawyer.
  const form = doc.getForm();
  setTextField(form, 'X_DAT_1', '');
  setTextField(form, 'X_DAT_4', '');
  await finalizeForm(doc);
  return doc;
}

/** What the client prints, with the reference in small print. */
export async function printSet(
  client: PackClient,
  papers: readonly PaperKey[],
  reference: string
): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  for (const paper of PAPERS.filter((k) => papers.includes(k))) {
    const src = await blankPaper(paper, client);
    for (const page of await out.copyPages(src, src.getPageIndices()))
      out.addPage(page);
  }
  const font = await out.embedFont(StandardFonts.Helvetica);
  for (const page of out.getPages())
    page.drawText(`Ref. ${reference}`, {
      x: page.getWidth() - 90,
      y: 12,
      size: 7,
      font,
    });
  return out.save();
}

/** The firm's placeholder: the paper crossed out on every page. */
export async function crossedOut(
  paper: PaperKey,
  client: PackClient
): Promise<Uint8Array> {
  const doc = await blankPaper(paper, client);
  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    const line = { thickness: 3, color: rgb(0.7, 0.1, 0.1) };
    const m = 30;
    page.drawLine({
      start: { x: m, y: m },
      end: { x: width - m, y: height - m },
      ...line,
    });
    page.drawLine({
      start: { x: m, y: height - m },
      end: { x: width - m, y: m },
      ...line,
    });
  }
  return doc.save();
}

/** As the pack builder's `renewed` papers: they replace the signed ones. */
export async function originalPlaceholders(
  client: PackClient
): Promise<{ poa: Uint8Array; a1310: Uint8Array }> {
  return {
    poa: await crossedOut('poa', client),
    a1310: await crossedOut('payment', client),
  };
}
