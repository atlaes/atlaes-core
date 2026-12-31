/**
 * "Sign again" (launch task 58, handover ch. 03 and 05). Pure: what each
 * signed document prints, and whether that changed since the client
 * authorised it.
 */

import { hasReply } from '../identity-correction-rules';
import { clientBankFromClaim, countryIso } from '../law-firm-pack';
import type { DirectPostalAgent } from '../drv-pack/direct-pack';
import { replyTypeFor } from '../drv-pack/pack';
import { v0901AnswerViews } from '../drv-pack/v0901-answers';
import { mapV0901Bank } from '../drv-pack/v0901-bank';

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
/** Printed only by the forms the client signs on the direct route. */
const DIRECT_FIELDS = [
  'phone',
  'bankName',
  'iban',
  'swiftBic',
  'accountNumber',
  'bsb',
  'bankRoutingCode',
  'requestedCurrency',
  'preferredCurrency',
  'bankStreet',
  'bankCity',
  'bankPostalCode',
  'bankCountry',
] as const;
type DetailField =
  | (typeof DETAIL_FIELDS)[number]
  | (typeof DIRECT_FIELDS)[number];

/** The claim's details the documents are made from, as migration 0124. */
export type PaperDetails = Partial<
  Record<DetailField, string | number | null>
> & {
  /** Direct route: staff's changes of the V0901 answers. */
  v0901Answers?: unknown;
  /** Direct route: from the settings, not from the claim (store.ts). */
  postalAgent?: DirectPostalAgent | null;
};

/** What a version of the document keeps of the claim. */
export const detailsOf = (
  paper: SignablePaper,
  claim: PaperDetails
): PaperDetails => ({
  ...Object.fromEntries(DETAIL_FIELDS.map((f) => [f, claim[f] ?? null])),
  ...(paper === 'direct_forms'
    ? {
        ...Object.fromEntries(DIRECT_FIELDS.map((f) => [f, claim[f] ?? null])),
        v0901Answers: claim.v0901Answers ?? null,
        postalAgent: claim.postalAgent ?? null,
      }
    : {}),
});

/**
 * Often empty when the client signs and completed by staff before a pack
 * can be built. Filling them in is not a change of what was signed.
 */
const COMPLETED_LATER = [
  'vsnr',
  'sex',
  'germanContributionMonths',
  'moveOutDate',
  'germanStreet',
  'germanPostalCode',
  'germanCity',
] as const satisfies readonly DetailField[];

const text = (v: unknown) =>
  String(v ?? '')
    .normalize('NFC')
    .trim()
    .replace(/\s+/g, ' ');

/**
 * The one table of what each signed document prints of the claim (from
 * services/drv-pack/pack.ts and direct-pack.ts). Whatever asks "does this
 * signature still fit?" asks here; a field added to a signed form is added
 * here. On the direct route `direct_forms` are the cover letter, V0901,
 * the postal authority and the reply form. Not in it: the day and the list
 * of enclosures on the cover letter, which are not the client's details.
 */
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
  const agent = () => {
    const a = d.postalAgent;
    // Saved before the salutation existed: as the settings read it.
    return a
      ? [a.salutation ?? 'Frau', a.name, a.coLine, a.street]
          .map(text)
          .concat(text(a.postalCode), text(a.city))
      : [];
  };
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
      text(d.phone),
      // Section 11 as the form shows it: no holder (11.4 stays empty), and
      // a BIC only where the form takes one.
      ...Object.values(
        mapV0901Bank(
          clientBankFromClaim(d as Parameters<typeof clientBankFromClaim>[0])
        ).fields
      ).map(text),
      ...v0901AnswerViews(
        d.v0901Answers as Parameters<typeof v0901AnswerViews>[0]
      ).map((a) => `${a.key}:${a.effective}`),
      ...agent(),
      ...reply(),
    ],
  };
  return JSON.stringify(parts[paper]());
}

/**
 * The first value of a detail that was empty when the client signed. It is
 * kept with the version, so that a later change of it counts as one.
 */
export function completedSince(
  v: { details: PaperDetails; completed?: PaperDetails | null },
  now: PaperDetails
): PaperDetails | null {
  const filled = COMPLETED_LATER.filter(
    (f) => !text(v.details[f]) && !text(v.completed?.[f]) && text(now[f])
  );
  return filled.length
    ? {
        ...v.completed,
        ...Object.fromEntries(filled.map((f) => [f, now[f]])),
      }
    : null;
}

/** Does the document still say what the client authorised? */
export function sameContent(
  paper: SignablePaper,
  authorised: PaperDetails,
  now: PaperDetails,
  completed?: PaperDetails | null
): boolean {
  if (printed(paper, authorised) === printed(paper, now)) return true;
  const base = { ...authorised, ...completed };
  const compared = { ...now };
  for (const f of COMPLETED_LATER)
    if (!text(base[f])) compared[f] = base[f] ?? null;
  return printed(paper, base) === printed(paper, compared);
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

/** What staff confirm with a scan; stored with the version. */
export const SCAN_CONFIRMATION =
  'I opened the scan. It shows the details as they are now, and the client’s signature.';

export const SCAN_NEEDS =
  'Write a note and confirm that you opened the scan and that it shows the details as they are now';
export const SCAN_TOO_OLD =
  'This file is older than the last change of the document. Ask for a scan that shows the new details.';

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
