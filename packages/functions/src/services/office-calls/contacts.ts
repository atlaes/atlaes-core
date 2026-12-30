/**
 * Who handles a case at the pension office (handover v1.2 ch. 04): the
 * named person, direct line and extension. They belong to the case, never to
 * the directory. Entries are only added; the current one is the one with
 * the latest event date, so a letter filed late does not replace a contact
 * from a later transfer, and earlier contacts stay in the history.
 */

import { and, desc, eq } from 'drizzle-orm';
import { clientContactLog } from '../../drizzle/schema/client-updates';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import {
  officeCaseContacts,
  type OfficeCaseContactRow,
} from '../../drizzle/schema/office-calls';
import { auditLogs } from '../../drizzle/schema/shared';
import { db } from '../../utils/db';
import { claimCase } from '../client-updates/case-columns';
import { isIsoDate, todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { StaffTaskError, people } from '../staff-tasks';
import { contactFromLetter, type LetterContact } from './letter-contact';
import { officeKey } from './offices';

export interface CaseContactView extends LetterContact {
  id: string;
  office: string | null;
  source: 'call' | 'letter' | 'manual';
  eventDate: IsoDate;
  confirmedBy: string | null;
  createdAt: string;
}

export interface CaseContactsView {
  current: CaseContactView | null;
  /** The current contact is from before the case moved to another office. */
  otherOffice: boolean;
  history: CaseContactView[];
  /** Read from letters, not confirmed yet. */
  suggestions: (LetterContact & { letterId: string; letterDate: IsoDate })[];
}

export interface CaseContactInput {
  name?: string | null;
  directLine?: string | null;
  extension?: string | null;
}

const clean = (v: string | null | undefined) => v?.trim() || null;

export function contactValues(input: CaseContactInput): LetterContact | null {
  const v = {
    name: clean(input.name),
    directLine: clean(input.directLine),
    extension: clean(input.extension),
  };
  return v.name || v.directLine || v.extension ? v : null;
}

/** The latest day the case moved to another office. */
const lastTransfer = async (claimId: string): Promise<IsoDate | null> => {
  const rows: { on: string; details: Record<string, string | null> | null }[] =
    await db
      .select({
        on: clientContactLog.contactDate,
        details: clientContactLog.details,
      })
      .from(clientContactLog)
      .where(
        and(
          eq(clientContactLog.claimId, claimId),
          eq(clientContactLog.type, 'transfer')
        )
      );
  const days = rows.map((r) =>
    isIsoDate(r.details?.date) ? r.details.date : r.on
  );
  return days.sort().at(-1) ?? null;
};

const officeOf = async (claimId: string): Promise<string | null> => {
  const [row] = await db
    .select({ office: claimCase.pensionOffice, drv: claimCase.drvOffice })
    .from(claimCase)
    .where(eq(claimCase.id, claimId))
    .limit(1);
  return row?.office || row?.drv || null;
};

export class CaseContactsService {
  static async list(claimId: string): Promise<CaseContactsView> {
    const rows: OfficeCaseContactRow[] = await db
      .select()
      .from(officeCaseContacts)
      .where(eq(officeCaseContacts.claimId, claimId))
      .orderBy(
        desc(officeCaseContacts.eventDate),
        desc(officeCaseContacts.createdAt)
      );
    const letters = await db
      .select({
        id: lawFirmLetters.id,
        text: lawFirmLetters.ocrText,
        extracted: lawFirmLetters.extracted,
        createdAt: lawFirmLetters.createdAt,
      })
      .from(lawFirmLetters)
      .where(
        and(
          eq(lawFirmLetters.claimId, claimId),
          eq(lawFirmLetters.ocrStatus, 'done')
        )
      )
      .orderBy(desc(lawFirmLetters.createdAt));
    const [who, office, moved] = await Promise.all([
      people(rows.map((r) => r.confirmedBy)),
      officeOf(claimId),
      lastTransfer(claimId),
    ]);
    const history = rows.map((r): CaseContactView => {
      const by = r.confirmedBy ? who.get(r.confirmedBy) : undefined;
      return {
        id: r.id,
        office: r.office,
        name: r.name,
        directLine: r.directLine,
        extension: r.extension,
        source: r.source as CaseContactView['source'],
        eventDate: r.eventDate,
        confirmedBy: by ? (by.name ?? by.email) : null,
        createdAt: r.createdAt.toISOString(),
      };
    });
    const same = (a: LetterContact, b: LetterContact) =>
      a.name === b.name &&
      a.directLine === b.directLine &&
      a.extension === b.extension;
    const used = new Set(rows.map((r) => r.letterId));
    const suggestions = letters.flatMap((l: (typeof letters)[number]) => {
      const found = used.has(l.id) ? null : contactFromLetter(l.text);
      if (!found || history.some((h) => same(h, found))) return [];
      const dated = l.extracted?.letterDate;
      return [
        {
          ...found,
          letterId: l.id,
          letterDate: isIsoDate(dated) ? dated : todayBerlin(l.createdAt),
        },
      ];
    });
    const current = history[0] ?? null;
    return {
      current,
      otherOffice:
        !!current &&
        ((!!moved && moved > current.eventDate) ||
          (!!current.office &&
            !!office &&
            officeKey(current.office) !== officeKey(office))),
      history,
      suggestions,
    };
  }

  /** Entered by hand, or a letter's contact confirmed (`letterId`). */
  static async add(
    claimId: string,
    input: CaseContactInput & { eventDate?: IsoDate; letterId?: string },
    actorId: string
  ): Promise<CaseContactsView> {
    const values = contactValues(input);
    if (!values)
      throw new StaffTaskError(
        'Give a name, a direct line or an extension',
        400
      );
    let eventDate = input.eventDate ?? todayBerlin();
    if (!isIsoDate(eventDate) || eventDate > todayBerlin())
      throw new StaffTaskError('The date cannot be in the future', 400);
    if (input.letterId) {
      const { suggestions } = await this.list(claimId);
      const letter = suggestions.find((s) => s.letterId === input.letterId);
      if (!letter)
        throw new StaffTaskError('This contact was handled already', 409);
      eventDate = letter.letterDate;
    }
    const [office, moved] = await Promise.all([
      officeOf(claimId),
      lastTransfer(claimId),
    ]);
    await db.transaction(async (tx: any) => {
      await tx
        .insert(officeCaseContacts)
        .values({
          claimId,
          ...values,
          // Before a transfer it was another office, not known here.
          office: moved && moved > eventDate ? null : office,
          source: input.letterId ? 'letter' : 'manual',
          letterId: input.letterId ?? null,
          eventDate,
          confirmedBy: actorId,
        })
        .onConflictDoNothing();
      await tx.insert(auditLogs).values({
        userId: actorId,
        action: 'office_contact_added',
        resource: 'claim',
        resourceId: claimId,
        details: { ...values, eventDate, letterId: input.letterId ?? null },
      });
    });
    return this.list(claimId);
  }
}
