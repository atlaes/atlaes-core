/**
 * The periods of the privacy rules: the handover's defaults until a manager
 * changes or confirms them (shared.privacy_periods). A changed number has
 * to be confirmed again; who confirmed and when is set here, never by the
 * caller.
 */

import { eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { privacyPeriods, type PrivacyPeriodRow } from '../../drizzle/schema';
import { auditLogs } from '../../drizzle/schema/shared';
import {
  PRIVACY_PERIODS,
  PRIVACY_PERIOD_KEYS,
  RETENTION_CLASS_KEYS,
  isPrivacyPeriodKey,
  type PeriodUnit,
  type PrivacyPeriodKey,
} from '../../utils/privacy-periods';
import type { Period, Periods } from '../../utils/retention-rules';
import type { TaskViewer } from '../../utils/staff-tasks';
import { StaffTaskError, people, type TaskPerson } from '../staff-tasks';

export interface PeriodView {
  key: PrivacyPeriodKey;
  label: string;
  starts: string;
  amount: number;
  unit: PeriodUnit;
  defaultAmount: number;
  max: number;
  confirmed: { at: string; by: TaskPerson | null; note: string | null } | null;
}

/** Only reads, so that a read-only transaction will do. */
type Reader = Pick<typeof db, 'select'>;

async function stored(
  exec: Reader
): Promise<Map<PrivacyPeriodKey, PrivacyPeriodRow>> {
  const rows: PrivacyPeriodRow[] = await exec.select().from(privacyPeriods);
  return new Map(
    rows.flatMap((r) => (isPrivacyPeriodKey(r.key) ? [[r.key, r]] : []))
  );
}

const periodOf = (
  key: PrivacyPeriodKey,
  row: PrivacyPeriodRow | undefined
): Period => ({
  amount: row?.amount ?? PRIVACY_PERIODS[key].amount,
  unit: PRIVACY_PERIODS[key].unit,
  confirmed: !!row?.confirmedAt,
});

export class PrivacyPeriodsService {
  static async one(key: PrivacyPeriodKey, exec: Reader = db): Promise<Period> {
    return periodOf(key, (await stored(exec)).get(key));
  }

  static async retention(exec: Reader = db): Promise<Periods> {
    const rows = await stored(exec);
    return Object.fromEntries(
      RETENTION_CLASS_KEYS.map((k) => [k, periodOf(k, rows.get(k))])
    ) as Periods;
  }

  static async list(): Promise<PeriodView[]> {
    const rows = await stored(db);
    const who = await people([...rows.values()].map((r) => r.confirmedBy));
    return PRIVACY_PERIOD_KEYS.map((key) => {
      const row = rows.get(key);
      const def = PRIVACY_PERIODS[key];
      return {
        key,
        label: def.label,
        starts: def.starts,
        amount: row?.amount ?? def.amount,
        unit: def.unit,
        defaultAmount: def.amount,
        max: def.max,
        confirmed: row?.confirmedAt
          ? {
              at: row.confirmedAt.toISOString(),
              by: (row.confirmedBy && who.get(row.confirmedBy)) || null,
              note: row.confirmedNote,
            }
          : null,
      };
    });
  }

  /** `confirm`: this number, as it is on the screen, was confirmed. */
  static async save(
    key: string,
    input: { amount: number; confirm: boolean; note?: string | null },
    actor: TaskViewer
  ): Promise<PeriodView[]> {
    if (!isPrivacyPeriodKey(key))
      throw new StaffTaskError('Unknown period', 404);
    const { amount } = input;
    const { max, unit } = PRIVACY_PERIODS[key];
    if (!Number.isInteger(amount) || amount < 1 || amount > max)
      throw new StaffTaskError(`Enter 1 to ${max} ${unit}`, 400);
    const note = input.note?.trim() || null;
    if (input.confirm && !note)
      throw new StaffTaskError(
        'Say who confirmed this period, for example the lawyer and the date.',
        400
      );
    const now = new Date();
    await db.transaction(async (tx: any) => {
      const [before] = await tx
        .select()
        .from(privacyPeriods)
        .where(eq(privacyPeriods.key, key))
        .for('update');
      const same = before?.amount === amount && !input.confirm;
      const set = {
        amount,
        confirmedAt: input.confirm ? now : same ? before.confirmedAt : null,
        confirmedBy: input.confirm
          ? actor.id
          : same
            ? before.confirmedBy
            : null,
        confirmedNote: input.confirm
          ? note
          : same
            ? before.confirmedNote
            : null,
        updatedBy: actor.id,
        updatedAt: now,
      };
      await tx
        .insert(privacyPeriods)
        .values({ key, ...set })
        .onConflictDoUpdate({ target: privacyPeriods.key, set });
      await tx.insert(auditLogs).values({
        userId: actor.id,
        action: input.confirm
          ? 'privacy_period_confirmed'
          : 'privacy_period_changed',
        resource: 'privacy_period',
        details: {
          key,
          unit,
          before: before?.amount ?? PRIVACY_PERIODS[key].amount,
          after: amount,
          note,
        },
      });
    });
    return this.list();
  }
}
