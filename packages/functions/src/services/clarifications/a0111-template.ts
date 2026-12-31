/**
 * ==================================================================
 *  THE ONE GAP: the official form A0111 is not in this repository.
 * ==================================================================
 * To switch the form on:
 *  1. put the current German edition (fillable PDF) at
 *     packages/functions/src/assets/gpr/a0111-form.pdf
 *  2. replace `null` below by its edition and field names, e.g.
 *       {
 *         edition: 'A0111-00, Version …',
 *         load: () => new Uint8Array(fs.readFileSync(<path of the asset>)),
 *         fields: { text: {…}, choice: {…}, rows: […], signature: {…}, … },
 *       }
 *     Load it as services/drv-pack/assets.ts loads the others.
 *  3. a0111.test.ts, "the template in the repository", then checks every
 *     name against the PDF.
 * Until then staff cannot choose the form, and everything else works: the
 * German reply, the evidence and forwarding them by hand.
 */
import type { A0111Template } from './a0111';

export const A0111_TEMPLATE: A0111Template | null = null;
