/**
 * "Sign again" (launch task 58, handover ch. 03 and 05). Pure: what each
 * signed document prints, and whether that changed since the client
 * authorised it.
 */

import { hasReply } from '../identity-correction-rules';
import { countryIso } from '../law-firm-pack';
import { replyTypeFor } from '../drv-pack/pack';

/**
 * The documents that carry the client's signature. On the direct route the
 * client signs the whole set, so it counts as one.
 */
export const SIGNABLE_PAPERS = [
  'a1310',
  'poa',
  'reply',
  'direct_forms',
] as const;
export type SignablePaper = (typeof SIGNABLE_PAPERS)[number];
export const isSignable = (key: string): key is SignablePaper =>
  (SIGNABLE_PAPERS as readonly string[]).includes(key);

/** Handover ch. 05, word for word. The text is stored with each version. */
export const CONFIRMATION_TEXT =
  'I confirm that the information provided is complete and correct and authorise the use of my previously provided signature on this document.';
export const SIGN_BUTTON = 'Sign and send to our team';

const DETAIL_FIELDS = [
  'firstName',
  'lastName',
  'birthName',
  'formerNames',
  'dateOfBirth',
  'placeOfBirth',
  'nationality',
  'sex',
  'passportNumber',
  'currentAddressLine1',
  'currentAddressLine2',
  'currentPostalCode',
  'currentCity',
  'currentCountry',
  'vsnr',
  'germanContributionMonths',
  'moveOutDate',
  'germanStreet',
  'germanPostalCode',
  'germanCity',
] as const;
type DetailField = (typeof DETAIL_FIELDS)[number];

/** The claim's details the documents are made from, as migration 0124. */
export type PaperDetails = Partial<Record<DetailField, string | number | null>>;

export const detailsOf = (claim: PaperDetails): PaperDetails =>
  Object.fromEntries(DETAIL_FIELDS.map((f) => [f, claim[f] ?? null]));

/**
 * Often empty when the client signs and completed by staff before a pack
 * can be built. Filling them in is not a change of what was signed.
 */
const COMPLETED_LATER: readonly DetailField[] = [
  'vsnr',
  'sex',
  'germanContributionMonths',
  'moveOutDate',
  'germanStreet',
  'germanPostalCode',
  'germanCity',
];

const text = (v: unknown) =>
  String(v ?? '')
    .normalize('NFC')
    .trim()
    .replace(/\s+/g, ' ');

/** What the document prints of the claim (services/drv-pack/pack.ts). */
export function printed(paper: SignablePaper, d: PaperDetails): string {
  const country = (v: unknown) => countryIso(text(v)) ?? text(v);
  const day = (v: unknown) => text(v).slice(0, 10);
  const vsnr = text(d.vsnr).replace(/\s/g, '').toUpperCase();
  const iso = countryIso(text(d.nationality));
  const reply = () => {
    const kind = iso
      ? replyTypeFor(iso, Number(d.germanContributionMonths ?? 0))
      : 'none';
    return kind === 'none' ? [kind] : [kind, vsnr, text(d.currentCity)];
  };
  const name = [text(d.lastName), text(d.firstName)];
  const parts: Record<SignablePaper, () => string[]> = {
    a1310: () => [
      vsnr,
      ...name,
      text(d.currentAddressLine1),
      text(d.currentPostalCode),
      text(d.currentCity),
      country(d.currentCountry),
    ],
    poa: () => [
      ...name,
      day(d.dateOfBirth),
      text(d.passportNumber),
      text(d.currentCity),
      country(d.currentCountry),
    ],
    reply,
    direct_forms: () => [
      ...parts.a1310(),
      text(d.currentAddressLine2),
      text(d.birthName),
      text(d.formerNames),
      day(d.dateOfBirth),
      text(d.placeOfBirth),
      country(d.nationality),
      text(d.sex),
      day(d.moveOutDate),
      text(d.germanStreet),
      text(d.germanPostalCode),
      text(d.germanCity),
      ...reply(),
    ],
  };
  return JSON.stringify(parts[paper]());
}

/** Does the document still say what the client authorised? */
export function sameContent(
  paper: SignablePaper,
  authorised: PaperDetails,
  now: PaperDetails
): boolean {
  const compared = { ...now };
  for (const f of COMPLETED_LATER)
    if (!text(authorised[f])) compared[f] = authorised[f] ?? null;
  return printed(paper, authorised) === printed(paper, compared);
}

/** The documents the client signs online on this route. */
export const papersOnRoute = (
  claim: PaperDetails & { handlingRoute?: string | null }
): SignablePaper[] =>
  claim.handlingRoute === 'direct'
    ? ['direct_forms']
    : hasReply(
          (claim.nationality as string | null) ?? null,
          (claim.germanContributionMonths as number | null) ?? null
        )
      ? ['a1310', 'poa', 'reply']
      : ['a1310', 'poa'];

/** How the client's account names them. */
export const CLIENT_LABELS: Record<SignablePaper, string> = {
  a1310: 'Payment form (A1310)',
  poa: 'Power of attorney',
  reply: 'Reply form',
  direct_forms: 'Application forms',
};

/**
 * Oldenburg-Bremen takes the power of attorney and the A1310 only as paper
 * originals signed by hand (handover ch. 03): never replaced by the online
 * signature.
 */
export const needsPaperOriginal = (
  paper: SignablePaper,
  carrier: string | null | undefined
): boolean => carrier === 'OLB' && (paper === 'a1310' || paper === 'poa');
