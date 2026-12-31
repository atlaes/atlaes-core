/**
 * Where the two paper originals of a claim stand. Read only; imports
 * nothing of the law firm service, which asks it for the portal, the pack
 * and the posting.
 */
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '../../utils/db';
import { whenTableExists } from '../../utils/missing-table';
import {
  outdated,
  originalsApply,
  originalsNeed,
  originalsState,
  type OriginalsNeed,
  type OriginalsState,
  type PaperStates,
} from '../../utils/paper-originals-rules';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import { identityCorrections } from '../../drizzle/schema/identity-corrections';
import {
  paperOriginalGuides,
  paperOriginals,
  type PaperOriginalGuide,
  type PaperOriginalsRow,
} from '../../drizzle/schema/paper-originals';
import { resolveCarrierForPack } from '../drv-pack/resolve-carrier';
import { vsnrPrefix } from '../drv-pack/register';
import { signedPapers } from '../identity-correction-rules';
import { drvPackClientFromClaim } from '../law-firm-pack';
import { OpsSettingsService } from '../ops-settings';
import { todayBerlin } from '../payout-flow/deadlines';
import { isSurvivorClaim } from '../survivor-claim';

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

function officeOf(claim: ClaimRow): {
  need: OriginalsNeed;
  office: string | null;
} {
  const applies =
    resolveCaseType(claim) === 'drv_refund' &&
    // Not decided yet: a DRV refund goes to the law firm by default.
    (claim.handlingRoute ?? 'law_firm') === 'law_firm' &&
    !isSurvivorClaim(claim);
  if (!applies) return { need: 'none', office: null };
  const { citizenshipIso, residenceIso } = drvPackClientFromClaim(claim);
  const vsnr = claim.vsnr?.trim() || null;
  // As on the cover letter: no office before the number is known or waived.
  const office =
    citizenshipIso && residenceIso && (vsnr || claim.vsnrWaivedAt)
      ? resolveCarrierForPack({
          lastOffice: 'UNKNOWN',
          vsnr: vsnr ?? '',
          citizenship: citizenshipIso,
          residence: residenceIso,
        })
      : null;
  return {
    need: originalsNeed({
      applies,
      carrier: office?.carrier ?? null,
      citizenship: citizenshipIso ?? null,
      residence: residenceIso ?? null,
      vsnrPrefix: vsnr ? vsnrPrefix(vsnr) : null,
    }),
    office: office?.carrierName ?? null,
  };
}

export interface OriginalsView {
  need: OriginalsNeed;
  office: string | null;
  needed: boolean;
  papers: PaperStates;
  state: OriginalsState;
  /** Latest physical receipt; null while a paper is outstanding. */
  receivedOn: string | null;
  row: PaperOriginalsRow | null;
}

/** For many claims at once; the rows may be locked by the caller. */
export async function originalsOf(
  claims: ClaimRow[],
  exec: any = db,
  flow?: OriginalsFlow
): Promise<Map<string, OriginalsView>> {
  const out = new Map<string, OriginalsView>();
  const offices = claims
    .map((claim) => ({ claim, ...officeOf(claim) }))
    .filter((o) => o.need !== 'none');
  if (!offices.length) return out;
  const ids = offices.map((o) => o.claim.id);
  const { active, startsOn } = flow ?? (await originalsFlow(exec));
  const rows = await read<PaperOriginalsRow>(exec, (tx) =>
    tx.select().from(paperOriginals).where(inArray(paperOriginals.claimId, ids))
  );
  const byClaim = new Map(rows.map((r) => [r.claimId, r]));
  const corrected = rows.some((r) => r.poaReceivedOn || r.paymentReceivedOn)
    ? await correctedOn(
        exec,
        offices.map((o) => o.claim).filter((c) => byClaim.has(c.id))
      )
    : new Map<string, { poa: string | null; payment: string | null }>();
  for (const { claim, need, office } of offices) {
    const row = byClaim.get(claim.id) ?? null;
    const last = corrected.get(claim.id);
    const papers: PaperStates = {
      poa: row
        ? outdated(row.poaReceivedOn, last?.poa ?? null)
          ? 'awaited'
          : row.poaState
        : 'awaited',
      payment: row
        ? outdated(row.paymentReceivedOn, last?.payment ?? null)
          ? 'awaited'
          : row.paymentState
        : 'awaited',
    };
    const state = originalsState(papers);
    const days = [row?.poaReceivedOn, row?.paymentReceivedOn].filter(
      (d): d is string => !!d
    );
    out.set(claim.id, {
      need,
      office,
      needed: originalsApply({
        // A pack on file without a decision was built with the signed pages,
        // before the flow was on: it can be posted as it is.
        decision: row ? row.needed : claim.submissionPackS3Key ? false : null,
        need,
        orderedOn: claim.submittedAt ? todayBerlin(claim.submittedAt) : null,
        startsOn: active ? startsOn : null,
      }),
      papers,
      state,
      receivedOn: state === 'received' ? (days.sort().at(-1) ?? null) : null,
      row,
    });
  }
  return out;
}

/** Berlin day of the last correction that changed each of the two papers. */
async function correctedOn(exec: any, claims: ClaimRow[]) {
  const out = new Map<string, { poa: string | null; payment: string | null }>();
  const rows = await read<typeof identityCorrections.$inferSelect>(exec, (tx) =>
    tx
      .select()
      .from(identityCorrections)
      .where(
        and(
          inArray(
            identityCorrections.claimId,
            claims.map((c) => c.id)
          ),
          eq(identityCorrections.person, 'applicant')
        )
      )
      .orderBy(desc(identityCorrections.createdAt))
  );
  for (const r of rows) {
    const claim = claims.find((c) => c.id === r.claimId)!;
    const keys = signedPapers(r.changes, {
      direct: false,
      clientSigned: true,
      certifiedA1002: false,
      contributionMonths: claim.germanContributionMonths,
    });
    const day = todayBerlin(r.createdAt);
    const at = out.get(r.claimId) ?? { poa: null, payment: null };
    // Newest first: the first hit of each paper counts.
    if (keys.includes('poa')) at.poa ??= day;
    if (keys.includes('a1310')) at.payment ??= day;
    out.set(r.claimId, at);
  }
  return out;
}

/** What the firm sees; null: this claim has no paper originals. */
export interface FirmOriginals {
  state: OriginalsState;
  receivedOn: string | null;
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
  return new Map(
    [...views]
      .filter(([, v]) => v.needed)
      .map(([id, v]) => [id, { state: v.state, receivedOn: v.receivedOn }])
  );
}

export const ORIGINALS_MISSING =
  'Invalid event: the two paper originals of this case are not both here and usable; please contact ATLAES';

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
  const view = claim && (await originalsOf([claim], exec)).get(claimId);
  if (view?.needed && view.state !== 'received')
    throw new Error(ORIGINALS_MISSING);
}
