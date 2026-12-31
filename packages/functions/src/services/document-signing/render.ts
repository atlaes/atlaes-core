/**
 * The documents the client reads and signs, cut out of the pack itself, so
 * that they are word for word what the pension office gets.
 */

import { createHash } from 'crypto';
import { PDFDocument } from 'pdf-lib';
import type { claimsTable } from '../../drizzle/schema/claims';
import { buildDirectSubmissionPack } from '../drv-pack/direct-pack';
import { buildSubmissionPack } from '../drv-pack/pack';
import {
  resolveCarrierForPack,
  type CarrierResolution,
} from '../drv-pack/resolve-carrier';
import {
  drvDirectPackClientFromClaim,
  drvPackClientFromClaim,
} from '../law-firm-pack';
import { OpsSettingsService } from '../ops-settings';
import type { SignablePaper } from './rules';

type ClaimRow = typeof claimsTable.$inferSelect;

const mappingOf = (claim: ClaimRow) =>
  claim.handlingRoute === 'direct'
    ? drvDirectPackClientFromClaim(claim)
    : drvPackClientFromClaim(claim);

/** What is still missing before the documents can be made. */
export const missingData = (claim: ClaimRow): string[] =>
  mappingOf(claim).missing;

export function officeOf(claim: ClaimRow): CarrierResolution | null {
  const m = mappingOf(claim);
  return m.client
    ? resolveCarrierForPack({
        lastOffice: 'UNKNOWN',
        vsnr: m.client.vsnr,
        citizenship: m.citizenshipIso!,
        residence: m.residenceIso!,
      })
    : null;
}

/** On the direct route the forms print more than `printed` compares. */
export async function shownHash(claim: ClaimRow): Promise<string | null> {
  if (claim.handlingRoute !== 'direct') return null;
  const { client, bank } = drvDirectPackClientFromClaim(claim);
  const agent = await OpsSettingsService.postalAgent();
  return createHash('sha256')
    .update(JSON.stringify([client, bank, agent]))
    .digest('hex');
}

/** The parts of the direct pack that carry the client's signature. */
const DIRECT_PARTS = ['cover', 'v0901', 'postal_authority', 'reply'];

/** `signature` null: the document to read, with an empty line. */
export async function renderDocuments(
  claim: ClaimRow,
  papers: SignablePaper[],
  signature: Uint8Array | null,
  date: Date
): Promise<Map<SignablePaper, Uint8Array>> {
  const resolution = officeOf(claim);
  if (!resolution?.entry)
    throw new Error('The documents cannot be made from this data');
  const signed = { signaturePng: signature, signedAt: date };
  let pack;
  if (claim.handlingRoute === 'direct') {
    const { client, bank } = drvDirectPackClientFromClaim(claim);
    pack = await buildDirectSubmissionPack({
      date,
      client: { ...client!, ...signed },
      bank,
      resolution,
      postalAgent: await OpsSettingsService.postalAgent(),
    });
  } else {
    const { client } = drvPackClientFromClaim(claim);
    pack = await buildSubmissionPack({
      aktenzeichen: claim.lawFirmRef ?? '',
      date,
      client: { ...client!, ...signed },
      resolution,
    });
  }
  const source = await PDFDocument.load(pack.pdf);
  const pagesOf = (keys: string[]) => {
    let at = 0;
    return pack.manifest.documents.flatMap((d) => {
      const pages = Array.from({ length: d.pages }, (_, i) => at + i);
      at += d.pages;
      return keys.includes(d.key) ? pages : [];
    });
  };
  const out = new Map<SignablePaper, Uint8Array>();
  for (const paper of papers) {
    const doc = await PDFDocument.create();
    const pages = await doc.copyPages(
      source,
      pagesOf(paper === 'direct_forms' ? DIRECT_PARTS : [paper])
    );
    pages.forEach((p) => doc.addPage(p));
    out.set(paper, await doc.save());
  }
  return out;
}
