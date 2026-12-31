/** A small form in place of the official A0111, which is not here. */
import { PDFDocument, PDFName, type PDFDict } from 'pdf-lib';
import {
  QUESTION_KEYS,
  type A0111Template,
} from '../services/clarifications/a0111';

export async function testA0111(rows = 2): Promise<A0111Template> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const form = doc.getForm();
  let y = 800;
  const text = (name: string) => {
    form
      .createTextField(name)
      .addToPage(page, { x: 40, y: (y -= 14), width: 300, height: 12 });
    return name;
  };
  // One field with a box for each answer, as on the forms of the DRV.
  const choice = (key: string) => {
    const box = form.createCheckBox(key);
    const labels = ['ja', 'nein'];
    for (const _ of labels)
      box.addToPage(page, { x: 400, y: (y -= 6), width: 5, height: 5 });
    box.acroField.getWidgets().forEach((w, i) => {
      const normal = w.getAppearances()!.normal as PDFDict;
      const on = w.getOnValue()!;
      normal.set(PDFName.of(labels[i]), normal.get(on)!);
      normal.delete(on);
    });
    return { field: key, yes: 'ja', no: 'nein' };
  };
  const fields: A0111Template['fields'] = {
    text: { vsnr: text('VSNR'), lastName: text('Name') },
    choice: {} as A0111Template['fields']['choice'],
    details: { parenting: text('Kinder') },
    rows: Array.from({ length: rows }, (_, i) => ({
      from: text(`von${i}`),
      to: text(`bis${i}`),
      what: text(`Art${i}`),
    })),
    signedOn: text('Datum'),
    signature: { page: 0, x: 40, y: 40, width: 120, height: 40 },
  };
  for (const key of QUESTION_KEYS) fields.choice[key] = choice(key);
  const bytes = await doc.save({ updateFieldAppearances: false });
  return { edition: 'TEST-1', load: () => bytes, fields };
}
