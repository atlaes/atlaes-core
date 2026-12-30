/**
 * The pension office directory (handover v1.2 ch. 04): hotline, telephone
 * hours and internal notes, shared by every case of an office. The caller
 * and managers keep it up to date; names are a manager's.
 */

import { asc, eq } from 'drizzle-orm';
import {
  pensionOffices,
  type PensionOfficeRow,
} from '../../drizzle/schema/office-calls';
import { auditLogs } from '../../drizzle/schema/shared';
import { db } from '../../utils/db';
import { StaffTaskError, people, type TaskPerson } from '../staff-tasks';

export interface PensionOfficeView {
  id: string;
  name: string;
  hotline: string | null;
  phoneHours: string | null;
  notes: string | null;
  active: boolean;
  verifiedAt: string | null;
  verifiedBy: TaskPerson | null;
}

export interface OfficeDetails {
  hotline?: string | null;
  phoneHours?: string | null;
  notes?: string | null;
  /** The number and the hours were checked just now. */
  verified?: boolean;
}

/** "DRV Bund", "Deutsche Rentenversicherung Bund" → "bund". */
export function officeKey(name: string | null | undefined): string {
  return (name ?? '')
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/deutsche rentenversicherung|\bdrv\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '');
}

/** The office a case names in free text; null when it is not in the list. */
export function findOffice<T extends { name: string }>(
  offices: T[],
  text: string | null | undefined
): T | null {
  const key = officeKey(text);
  return (key && offices.find((o) => officeKey(o.name) === key)) || null;
}

const clean = (v: string | null | undefined) =>
  v === undefined ? undefined : v?.trim() || null;

async function views(rows: PensionOfficeRow[]): Promise<PensionOfficeView[]> {
  const who = await people(rows.map((r) => r.verifiedBy));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    hotline: r.hotline,
    phoneHours: r.phoneHours,
    notes: r.notes,
    active: r.active,
    verifiedAt: r.verifiedAt?.toISOString() ?? null,
    verifiedBy: (r.verifiedBy && who.get(r.verifiedBy)) || null,
  }));
}

export class PensionOfficesService {
  static async list(
    opts: { inactive?: boolean } = {}
  ): Promise<PensionOfficeView[]> {
    const rows = await db
      .select()
      .from(pensionOffices)
      .where(opts.inactive ? undefined : eq(pensionOffices.active, true))
      .orderBy(asc(pensionOffices.name));
    return views(rows);
  }

  static async update(
    id: string,
    input: OfficeDetails & { name?: string; active?: boolean },
    actorId: string
  ): Promise<PensionOfficeView> {
    return db.transaction(async (tx: any) => {
      const [before]: PensionOfficeRow[] = await tx
        .select()
        .from(pensionOffices)
        .where(eq(pensionOffices.id, id))
        .for('update');
      if (!before) throw new StaffTaskError('Pension office not found', 404);
      if (input.name) await this.requireNewName(tx, input.name, id);
      const next = {
        name: clean(input.name) ?? before.name,
        hotline: clean(input.hotline) ?? null,
        phoneHours: clean(input.phoneHours) ?? null,
        notes: clean(input.notes) ?? null,
        active: input.active ?? before.active,
      };
      if (input.hotline === undefined) next.hotline = before.hotline;
      if (input.phoneHours === undefined) next.phoneHours = before.phoneHours;
      if (input.notes === undefined) next.notes = before.notes;
      // A changed number or hours nobody checked is not verified any more.
      const changed =
        next.hotline !== before.hotline ||
        next.phoneHours !== before.phoneHours;
      const verified = input.verified
        ? { verifiedAt: new Date(), verifiedBy: actorId }
        : changed
          ? { verifiedAt: null, verifiedBy: null }
          : {};
      const [row] = await tx
        .update(pensionOffices)
        .set({ ...next, ...verified, updatedAt: new Date() })
        .where(eq(pensionOffices.id, id))
        .returning();
      await tx.insert(auditLogs).values({
        userId: actorId,
        action: 'pension_office_updated',
        resource: 'pension_office',
        resourceId: id,
        details: {
          before: {
            name: before.name,
            hotline: before.hotline,
            phoneHours: before.phoneHours,
            notes: before.notes,
            active: before.active,
          },
          after: next,
          verified: !!input.verified,
        },
      });
      return (await views([row]))[0];
    });
  }

  static async create(
    input: { name: string } & OfficeDetails,
    actorId: string
  ): Promise<PensionOfficeView> {
    const name = input.name.trim();
    return db.transaction(async (tx: any) => {
      await this.requireNewName(tx, name);
      const [row] = await tx
        .insert(pensionOffices)
        .values({
          name,
          hotline: clean(input.hotline),
          phoneHours: clean(input.phoneHours),
          notes: clean(input.notes),
          ...(input.verified
            ? { verifiedAt: new Date(), verifiedBy: actorId }
            : {}),
        })
        .returning();
      await tx.insert(auditLogs).values({
        userId: actorId,
        action: 'pension_office_created',
        resource: 'pension_office',
        resourceId: row.id,
        details: { name },
      });
      return (await views([row]))[0];
    });
  }

  private static async requireNewName(
    tx: Pick<typeof db, 'select'>,
    name: string,
    own?: string
  ): Promise<void> {
    const rows: { id: string; name: string }[] = await tx
      .select({ id: pensionOffices.id, name: pensionOffices.name })
      .from(pensionOffices);
    if (!officeKey(name))
      throw new StaffTaskError('Give the name of the office', 400);
    if (
      findOffice(
        rows.filter((r) => r.id !== own),
        name
      )
    )
      throw new StaffTaskError('This office is already in the list', 409);
  }
}
