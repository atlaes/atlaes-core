/**
 * What staff who are not managers changed on published decisions so that
 * less money is missing. Correcting a decision is their daily work; the
 * manager who completes the claim looks at the list and confirms it. So is
 * an award whose money came with the payout of another decision.
 *
 * Only what still counts is listed: a value that is back where it was, or
 * that a manager changed afterwards, needs no confirmation.
 */
import { createHash } from 'node:crypto';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { claimsTable } from '../../drizzle/schema/claims';
import { auditLogs, profiles, users } from '../../drizzle/schema/shared';
import { can } from '../../utils/staff-roles';
import { StaffRolesService } from '../staff-roles';
import {
  awardRecord,
  carriedAwards,
  settleAwards,
  settledRests,
} from './missing-awards';

export interface AwardChange {
  decisionId: string;
  decisionDate: string | null;
  /** `carried` is no change: nobody did it, `by` and `at` are null. */
  what: 'amount' | 'award' | 'date' | 'rest' | 'carried';
  from: string;
  to: string;
  by: string | null;
  at: string | null;
  /** The note with which the task was completed. */
  note?: string | null;
}

type Values = {
  refundAmountEur?: string | number | null;
  decisionDate?: string | null;
  awardBasis?: string | null;
  priorAwardEur?: string | number | null;
};
interface LogEntry {
  userId: string | null;
  at: Date | null;
  details: { decisionId?: string; former?: Values; patch?: Values } | null;
}

/** One correction of one value. */
interface Step<T> {
  from: T;
  to: T;
  manager: boolean;
  /** A manager approved the value, also when it stayed the same. */
  approves: boolean;
  entry: LogEntry;
}

/**
 * The steps that still need a manager. `settled`: compared with the last
 * value that needs no confirmation, nothing was reduced.
 */
function unconfirmed<T>(
  steps: Step<T>[],
  settled: (now: T, known: T) => boolean
): Step<T>[] {
  let open: Step<T>[] = [];
  let known: T | undefined;
  for (const s of steps) {
    if (s.manager && (s.approves || s.from !== s.to)) {
      open = [];
      known = s.to;
      continue;
    }
    if (s.from === s.to) continue;
    if (known === undefined) known = s.from;
    if (settled(s.to, known)) {
      open = [];
      known ??= s.to;
    } else open.push(s);
  }
  return open;
}

const NOT_RECORDED = 'not recorded';
const euro = (cents: number) => `EUR ${(cents / 100).toFixed(2)}`;
const toCents = (v: string | number) => Math.round(Number(v) * 100);

/** In cents; null: empty; infinite: the former amount was not logged. */
const amountOf = (v?: Values): number | null => {
  if (!v) return Infinity;
  return v.refundAmountEur == null ? null : toCents(v.refundAmountEur);
};
const amountText = (c: number | null) => {
  if (c === null) return 'empty';
  return c === Infinity ? NOT_RECORDED : euro(c);
};
const dateOf = (v?: Values) =>
  v ? (v.decisionDate ?? 'no date') : NOT_RECORDED;
const awardOf = (v?: Values) => {
  if (!v) return NOT_RECORDED;
  if (!v.awardBasis) return 'not a further award';
  const prior = v.priorAwardEur == null ? 0 : toCents(v.priorAwardEur);
  return `${v.awardBasis === 'cumulative' ? 'revised total' : 'additional amount'}, ${euro(prior)} awarded before`;
};
const same = (now: string, known: string) => now === known;

/** Oldest first. Empty where the DRV pays the client itself. */
export async function changesToConfirm(
  claim: typeof claimsTable.$inferSelect,
  exec: any
): Promise<AwardChange[]> {
  const record = await awardRecord(claim, exec);
  if (!record) return [];
  const { decisions, releases, oldProcess, settled } = record;
  const log: LogEntry[] = await exec
    .select({
      userId: auditLogs.userId,
      at: auditLogs.createdAt,
      details: auditLogs.details,
    })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.resourceId, claim.id),
        eq(auditLogs.action, 'payout_decision_corrected')
      )
    )
    .orderBy(asc(auditLogs.createdAt));
  const staff = await peopleOf(
    [...log.map((l) => l.userId), ...[...settled.values()].map((t) => t.by)],
    exec
  );
  const isManager = (id: string | null) => !!id && !!staff.get(id)?.manager;
  const signed = (id: string | null, at: Date | null) => ({
    by: (id && staff.get(id)?.name) || null,
    at: at?.toISOString() ?? null,
  });

  const changes: AwardChange[] = [];
  for (const d of decisions) {
    const mine = log.filter(
      (l) => l.details?.decisionId === d.id && l.at && l.at >= d.publishedAt!
    );
    /** Each value as it was before, and as the next entry found it. */
    const steps = <T>(
      keys: (keyof Values)[],
      read: (v?: Values) => T
    ): Step<T>[] => {
      const entries = mine.filter((l) =>
        keys.some((k) => k in (l.details?.patch ?? {}))
      );
      return entries.map((entry, i) => ({
        from: read(entry.details?.former),
        to: read(entries[i + 1]?.details?.former ?? d),
        manager: isManager(entry.userId),
        approves:
          keys.includes('awardBasis') && !!entry.details?.patch?.awardBasis,
        entry,
      }));
    };
    const add = <T>(
      what: AwardChange['what'],
      open: Step<T>[],
      text: (v: T) => string
    ) => {
      for (const s of open)
        changes.push({
          decisionId: d.id,
          decisionDate: d.decisionDate,
          what,
          from: text(s.from),
          to: text(s.to),
          ...signed(s.entry.userId, s.entry.at),
        });
    };
    add(
      'amount',
      unconfirmed(
        steps(['refundAmountEur'], amountOf),
        // A first amount after the publication is confirmed as well.
        (now, known) =>
          now === known || (now !== null && known !== null && now >= known)
      ),
      amountText
    );
    add(
      'award',
      unconfirmed(steps(['awardBasis', 'priorAwardEur'], awardOf), same),
      String
    );
    add('date', unconfirmed(steps(['decisionDate'], dateOf), same), String);
  }

  // Only a closing without which money would be missing.
  const { open: without } = settleAwards(decisions, releases, oldProcess);
  for (const [releaseId, task] of settled) {
    if (isManager(task.by)) continue;
    const decisionId = releases.find((r) => r.id === releaseId)?.decisionId;
    const m = without.find((x) => x.decisionId === decisionId);
    if (!m) continue;
    changes.push({
      decisionId: m.decisionId,
      decisionDate: m.decisionDate,
      what: 'rest',
      from:
        m.missingEur === null
          ? 'missing'
          : `EUR ${m.missingEur.toFixed(2)} missing`,
      to: 'nothing more will come',
      ...signed(task.by, task.at),
      note: task.note,
    });
  }
  const carried = carriedAwards(
    decisions,
    releases,
    oldProcess,
    settledRests(record)
  );
  for (const a of carried?.awards ?? [])
    changes.push({
      decisionId: a.decisionId,
      decisionDate: a.decisionDate,
      what: 'carried',
      from: `EUR ${a.missingEur!.toFixed(2)} without a payout of its own`,
      to: carried!.surplus
        .map((s) => {
          const r = releases.find((x) => x.id === s.releaseId);
          const source = r
            ? `payout of ${r.valueDate}${r.statementReference ? ` (${r.statementReference})` : ''}`
            : 'refund of the old process';
          return `${source} is EUR ${s.eur.toFixed(2)} above its award`;
        })
        .join('; '),
      by: null,
      at: null,
    });
  return changes.sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
}

/** The role is the one of today; a deleted account has none. */
async function peopleOf(ids: (string | null)[], exec: any) {
  const unique = [...new Set(ids.filter((id): id is string => !!id))];
  const people = new Map<string, { name: string; manager: boolean }>();
  if (!unique.length) return people;
  const rows: {
    id: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
  }[] = await exec
    .select({
      id: users.id,
      email: users.email,
      firstName: profiles.firstName,
      lastName: profiles.lastName,
    })
    .from(users)
    .leftJoin(profiles, eq(profiles.userId, users.id))
    .where(inArray(users.id, unique));
  for (const u of rows) {
    const role = await StaffRolesService.staffRole(u.id, exec);
    people.set(u.id, {
      name: [u.firstName, u.lastName].filter(Boolean).join(' ') || u.email,
      manager: !!role && can(role, 'claims.decide'),
    });
  }
  return people;
}

/** Stands for exactly this list; any other list has another one. */
export const changesKey = (changes: AwardChange[]): string =>
  createHash('sha256').update(JSON.stringify(changes)).digest('hex');
