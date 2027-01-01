/**
 * Where the two paper originals of a claim stand. Read only; imports
 * nothing of the law firm service, which asks it for the portal, the pack
 * and the posting.
 */
import { createHash } from 'node:crypto';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '../../utils/db';
import { whenTableExists } from '../../utils/missing-table';
import {
  factsChanged,
  originalsApply,
  originalsNeed,
  originalsState,
  papersToPost,
  printedText,
  releaseWaitsForOriginals,
  sameText,
  type DecisionFacts,
  type OriginalsNeed,
  type OriginalsState,
  type PaperKey,
  type PaperState,
  type PaperStates,
  type PrintedDetails,
} from '../../utils/paper-originals-rules';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import { identityCorrections } from '../../drizzle/schema/identity-corrections';
import { auditLogs } from '../../drizzle/schema/shared';
import {
  paperOriginalGuides,
  paperOriginals,
  type PaperOriginalGuide,
  type PaperOriginalsRow,
} from '../../drizzle/schema/paper-originals';
import { isPosted } from '../document-signing/pack-current';
import { resolveCarrierForPack } from '../drv-pack/resolve-carrier';
import { vsnrPrefix } from '../drv-pack/register';
import { signedPapers } from '../identity-correction-rules';
import { countryIso, drvPackClientFromClaim } from '../law-firm-pack';
import { OpsSettingsService } from '../ops-settings';
import { todayBerlin } from '../payout-flow/deadlines';
import {
  packByHand,
  withSurvivorPacks,
  type SurvivorPackFlag,
} from '../survivor-pack';

export type ClaimRow = typeof claimsTable.$inferSelect;

/** In a savepoint: between a deploy and its migration nothing is there. */
const read = <T>(exec: any, run: (tx: any) => Promise<T[]>): Promise<T[]> =>
  whenTableExists<T[]>(() => exec.transaction(run), []);

export async function currentGuide(
  exec: any = db
): Promise<PaperOriginalGuide | null> {
  const [row] = await read<PaperOriginalGuide>(exec, (tx) =>
    tx
      .select()
      .from(paperOriginalGuides)
      .where(isNull(paperOriginalGuides.withdrawnAt))
      .limit(1)
  );
  return row ?? null;
}

export interface OriginalsFlow {
  /** Address, guide and a start day that has come: clients may be asked. */
  active: boolean;
  /** What is still missing, for the settings and the claim page. */
  missing: ('address' | 'guide' | 'start')[];
  address: string[];
  startsOn: string | null;
  receiptMailFrom: string | null;
  guide: PaperOriginalGuide | null;
}

export async function originalsFlow(
  exec: any = db,
  now = new Date()
): Promise<OriginalsFlow> {
  const s = await OpsSettingsService.paperOriginals();
  const guide = await currentGuide(exec);
  const missing: OriginalsFlow['missing'] = [
    ...(s.firmAddress.length ? [] : (['address'] as const)),
    ...(guide ? [] : (['guide'] as const)),
    ...(s.startsOn && s.startsOn <= todayBerlin(now)
      ? []
      : (['start'] as const)),
  ];
  return {
    active: !missing.length,
    missing,
    address: s.firmAddress,
    startsOn: s.startsOn,
    receiptMailFrom: s.receiptMailFrom,
    guide,
  };
}

function officeOf(claim: ClaimRow & SurvivorPackFlag): {
  need: OriginalsNeed;
  office: string | null;
  facts: DecisionFacts;
} {
  const applies =
    resolveCaseType(claim) === 'drv_refund' &&
    // Not decided yet: a DRV refund goes to the law firm by default.
    (claim.handlingRoute ?? 'law_firm') === 'law_firm' &&
    !packByHand(claim);
  const { citizenshipIso, residenceIso } = drvPackClientFromClaim(claim);
  const vsnr = claim.vsnr?.trim() || null;
  // As on the cover letter: no office before the number is known or waived.
  const office =
    applies && citizenshipIso && residenceIso && (vsnr || claim.vsnrWaivedAt)
      ? resolveCarrierForPack({
          lastOffice: 'UNKNOWN',
          vsnr: vsnr ?? '',
          citizenship: citizenshipIso,
          residence: residenceIso,
        })
      : null;
  const facts: DecisionFacts = {
    carrier: office?.carrier ?? null,
    citizenship: citizenshipIso ?? null,
    residence: residenceIso ?? null,
    vsnrPrefix: vsnr ? vsnrPrefix(vsnr) : null,
  };
  return {
    need: originalsNeed({ applies, ...facts }),
    office: office?.carrierName ?? null,
    facts,
  };
}

/** Hash of what each paper prints for the claim as it is now. */
function printsOf(claim: ClaimRow): Record<PaperKey, string> {
  const details: PrintedDetails = {
    firstName: claim.firstName,
    lastName: claim.lastName,
    dateOfBirth: claim.dateOfBirth,
    passportNumber: claim.passportNumber,
    vsnr: claim.vsnr,
    street: claim.currentAddressLine1,
    postalCode: claim.currentPostalCode,
    city: claim.currentCity,
    country: countryIso(claim.currentCountry) ?? claim.currentCountry,
  };
  const hash = (k: PaperKey) =>
    createHash('sha256').update(printedText(k, details)).digest('hex');
  return { poa: hash('poa'), payment: hash('payment') };
}

/** The mark of a pack with the two papers crossed out. */
export const ORIGINALS_MARK = { paperOriginals: true } as const;

/** The signed pages and the crossed-out ones never stand in for each other. */
export function packFits(
  claim: Pick<ClaimRow, 'submissionPackS3Key' | 'submissionPackManifest'>,
  needed: boolean
): boolean {
  return !claim.submissionPackS3Key || crossedOutPack(claim) === needed;
}
const crossedOutPack = (
  claim: Pick<ClaimRow, 'submissionPackManifest'>
): boolean =>
  (claim.submissionPackManifest as { paperOriginals?: boolean } | null)
    ?.paperOriginals === true;

export interface OriginalsView {
  need: OriginalsNeed;
  office: string | null;
  facts: DecisionFacts;
  needed: boolean;
  /**
   * Changed since staff decided, so they have to look again. Until then
   * their "needed" stays, and instead of "not needed" the rule counts.
   */
  lapsed: string[];
  papers: PaperStates;
  state: OriginalsState;
  /** Latest physical receipt; null while a paper is outstanding. */
  receivedOn: string | null;
  prints: Record<PaperKey, string>;
  /** Outstanding papers the client never got with the details of now. */
  toAsk: PaperKey[];
  row: PaperOriginalsRow | null;
}

/** For many claims at once; the rows may be locked by the caller. */
export async function originalsOf(
  claims: ClaimRow[],
  exec: any = db,
  flow?: OriginalsFlow
): Promise<Map<string, OriginalsView>> {
  const out = new Map<string, OriginalsView>();
  const offices = (await withSurvivorPacks(claims, exec))
    .map((claim) => ({ claim, ...officeOf(claim) }))
    .filter((o) => o.need !== 'none');
  if (!offices.length) return out;
  const ids = offices.map((o) => o.claim.id);
  const { active, startsOn } = flow ?? (await originalsFlow(exec));
  const rows = await read<PaperOriginalsRow>(exec, (tx) =>
    tx.select().from(paperOriginals).where(inArray(paperOriginals.claimId, ids))
  );
  const byClaim = new Map(rows.map((r) => [r.claimId, r]));
  for (const { claim, need, office, facts } of offices) {
    const row = byClaim.get(claim.id) ?? null;
    const prints = printsOf(claim);
    const lapsed =
      row?.source === 'staff'
        ? factsChanged(row.decidedFor, facts, row.needed)
        : [];
    // A received paper counts for the details it prints.
    const stateOf = (
      state: PaperState | undefined,
      print: string | null | undefined,
      now: string
    ): PaperState =>
      !state || (state === 'received' && print !== now) ? 'awaited' : state;
    const papers: PaperStates = {
      poa: stateOf(row?.poaState, row?.poaPrint, prints.poa),
      payment: stateOf(row?.paymentState, row?.paymentPrint, prints.payment),
    };
    const state = originalsState(papers);
    const days = [row?.poaReceivedOn, row?.paymentReceivedOn].filter(
      (d): d is string => !!d
    );
    // A pack on file without a decision was built with the signed pages,
    // before the flow was on: it can be posted as it is.
    const before =
      !row && !!claim.submissionPackS3Key && !crossedOutPack(claim);
    out.set(claim.id, {
      need,
      office,
      facts,
      needed: originalsApply({
        decision: row && {
          needed: row.needed,
          source: row.source,
          lapsed: lapsed.length > 0,
        },
        need,
        orderedOn: claim.submittedAt ? todayBerlin(claim.submittedAt) : null,
        startsOn: active && !before ? startsOn : null,
      }),
      lapsed,
      papers,
      state,
      receivedOn: state === 'received' ? (days.sort().at(-1) ?? null) : null,
      prints,
      toAsk: papersToPost(papers).filter(
        (k) => !row?.askedAt || row.clientPrints?.[k] !== prints[k]
      ),
      row,
    });
  }
  return out;
}

/** Berlin day of the last correction that changed each of the two papers. */
export async function correctedOn(
  claim: ClaimRow,
  exec: any = db
): Promise<Record<PaperKey, string | null>> {
  const at: Record<PaperKey, string | null> = { poa: null, payment: null };
  const rows = await read<typeof identityCorrections.$inferSelect>(exec, (tx) =>
    tx
      .select()
      .from(identityCorrections)
      .where(
        and(
          eq(identityCorrections.claimId, claim.id),
          eq(identityCorrections.person, 'applicant')
        )
      )
      .orderBy(desc(identityCorrections.createdAt))
  );
  for (const r of rows) {
    const keys = signedPapers(
      r.changes.filter((c) => !sameText(c.before, c.after)),
      {
        direct: false,
        clientSigned: true,
        certifiedA1002: false,
        contributionMonths: claim.germanContributionMonths,
      }
    );
    const day = todayBerlin(r.createdAt);
    // Newest first: the first hit of each paper counts.
    if (keys.includes('poa')) at.poa ??= day;
    if (keys.includes('a1310')) at.payment ??= day;
  }
  return at;
}

/**
 * Berlin day of the last other change (address, insurance number) of what
 * each paper prints: an envelope from before it holds the old form.
 */
export async function detailsChangedOn(
  claim: ClaimRow,
  exec: any = db
): Promise<Record<PaperKey, string | null>> {
  const at: Record<PaperKey, string | null> = { poa: null, payment: null };
  const changes: { at: Date; details: unknown }[] = await exec
    .select({ at: auditLogs.createdAt, details: auditLogs.details })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.resourceId, claim.id),
        inArray(auditLogs.action, [
          'claim_client_details_updated',
          'claim_drv_pack_data_updated',
        ])
      )
    )
    .orderBy(desc(auditLogs.createdAt));
  const now = printsOf(claim);
  let then = claim;
  for (const c of changes) {
    then = { ...then, ...(c.details as { before?: object } | null)?.before };
    const old = printsOf(then);
    for (const k of ['poa', 'payment'] as const)
      if (old[k] !== now[k]) at[k] ??= todayBerlin(c.at);
  }
  return at;
}

/**
 * The papers of the pack the client signs by hand and posts, as the
 * signature checks call them. Their new signature after a change comes by
 * post: no scan and no online signature is asked for, and the posting
 * waits for the originals instead. Empty for every other claim.
 *
 * The one place that answers this: whoever asks whether a signature is
 * missing leaves these papers out.
 */
export const signedByPost = async (
  claimId: string,
  exec: any = db
): Promise<ReadonlySet<string>> =>
  new Set((await postedPapers(claimId, exec)).keys());

/** The same papers with where their originals stand. */
export const postedPapers = async (
  claimId: string,
  exec: any = db
): Promise<ReadonlyMap<string, PaperState>> =>
  (await postedPapersOf([claimId], exec)).get(claimId) ?? new Map();

/** For many claims; the number of queries does not grow with them. */
export async function postedPapersOf(
  claimIds: string[],
  exec: any = db
): Promise<Map<string, ReadonlyMap<string, PaperState>>> {
  if (!claimIds.length) return new Map();
  const claims: ClaimRow[] = await exec
    .select()
    .from(claimsTable)
    .where(inArray(claimsTable.id, claimIds));
  return new Map(
    [...(await originalsOf(claims, exec))]
      .filter(([, v]) => v.needed)
      .map(([id, v]) => [
        id,
        new Map([
          ['a1310', v.papers.payment],
          ['poa', v.papers.poa],
        ]),
      ])
  );
}

export const RELEASE_NEEDS_ORIGINALS =
  'DRV Oldenburg-Bremen only accepts the power of attorney and the payment declaration as signed paper originals, and neither the paper route nor a receipt of both is recorded for this claim. A signature made online is not enough. Tell a manager: the settings “Paper originals” have to be complete; then decide “needed” under “Paper originals” on the claim page';

/**
 * Why a case cannot go to the firm yet; null: it can. Asked for the first
 * release and for resuming a stopped case, whose office may have become
 * another one. A case that is with the firm is not touched.
 */
export async function releaseOriginalsBlock(
  claim: ClaimRow,
  exec: any = db
): Promise<string | null> {
  const stopped = !!claim.lawFirmStoppedAt && !claim.lawFirmSubmittedAt;
  if (claim.lawFirmReleasedAt && !stopped) return null;
  const view = (await originalsOf([claim], exec)).get(claim.id);
  return view && releaseWaitsForOriginals(view)
    ? RELEASE_NEEDS_ORIGINALS
    : null;
}

/** What the firm sees; null: this claim has no paper originals. */
export interface FirmOriginals {
  state: OriginalsState;
  receivedOn: string | null;
  papers: Record<PaperKey, { state: PaperState; receivedOn: string | null }>;
}

export async function firmOriginals(
  claimIds: string[]
): Promise<Map<string, FirmOriginals>> {
  if (!claimIds.length) return new Map();
  const claims = await db
    .select()
    .from(claimsTable)
    .where(inArray(claimsTable.id, claimIds));
  const views = await originalsOf(claims);
  const paper = (state: PaperState, day: string | null | undefined) => ({
    state,
    receivedOn: state === 'received' ? (day ?? null) : null,
  });
  return new Map(
    [...views]
      .filter(([, v]) => v.needed)
      .map(([id, v]) => [
        id,
        {
          state: v.state,
          receivedOn: v.receivedOn,
          papers: {
            poa: paper(v.papers.poa, v.row?.poaReceivedOn),
            payment: paper(v.papers.payment, v.row?.paymentReceivedOn),
          },
        },
      ])
  );
}

export const ORIGINALS_MISSING =
  'Invalid event: the two paper originals of this case are not both here and usable; please contact ATLAES';

export const PACK_OUT_OF_DATE =
  'Invalid event: download the submission package before recording the submission; the one on file is out of date';

/** Asked before a posting is recorded, and again under the claim's lock. */
export async function refusePostingWithoutOriginals(
  claimId: string,
  exec: any = db
): Promise<void> {
  const [claim] = await exec
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!claim) return;
  const view = (await originalsOf([claim], exec)).get(claimId);
  const needed = view?.needed ?? false;
  if (needed && view!.state !== 'received') throw new Error(ORIGINALS_MISSING);
  if (!packFits(claim, needed) && !(await isPosted(claim, exec)))
    throw new Error(PACK_OUT_OF_DATE);
}

/**
 * False: the pack on file was built for the other kind of pages. What was
 * posted stays as it is, also when staff recorded the posting.
 */
export async function packStillFits(
  claim: ClaimRow,
  exec: any = db
): Promise<boolean> {
  if (claim.lawFirmSubmittedAt || !claim.submissionPackS3Key) return true;
  const view = (await originalsOf([claim], exec)).get(claim.id);
  return (
    packFits(claim, view?.needed ?? false) || (await isPosted(claim, exec))
  );
}
