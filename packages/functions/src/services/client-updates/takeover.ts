/**
 * Personal takeover (handover v1.2 ch. 04, row 04-20): a senior person has
 * the client contact of a case themselves until it is resolved.
 *
 *  - Who may: the capability `customer.takeover`. A person takes over for
 *    themselves only; nobody signs with another person's name.
 *  - While it lasts, e-mails staff write are sent by that person, with their
 *    name, role and photo. Automated e-mails keep the team's name, and
 *    replies keep going to the shared mailbox.
 *  - Asking somebody for advice changes nothing here. It ends only when a
 *    person with the capability ends it, or takes over, with a reason.
 */

import { and, desc, eq, isNull } from 'drizzle-orm';
import { auditLogs } from '../../drizzle/schema/shared';
import { clientUpdateTasks } from '../../drizzle/schema/client-updates';
import { contactTakeovers } from '../../drizzle/schema/contact-takeovers';
import { db } from '../../utils/db';
import { OpsSettingsService } from '../ops-settings';
import { signerHeadshotUrl, signerProfile } from '../payout-emails/signers';
import { people } from '../staff-tasks';
import type { Executor } from '../staff-tasks/store';
import { claimCase, isClientUpdateCase } from './case-columns';

type Row = typeof contactTakeovers.$inferSelect;

export interface PersonalSigner {
  userId: string | null;
  name: string;
  role: string;
  /** Null: no photo on file, the name and role stand alone. */
  headshotUrl: string | null;
}

export const signatureOf = (s: Pick<PersonalSigner, 'name' | 'role'>) =>
  `${s.name}\n${s.role}`;

/** The text ends with this person's name and role. */
export const isSignedBy = (
  body: string,
  s: Pick<PersonalSigner, 'name' | 'role'>
) => body.trimEnd().endsWith(`\n${signatureOf(s)}`);

async function activeRow(
  executor: Pick<Executor, 'select'>,
  claimId: string
): Promise<Row | null> {
  const [row] = await executor
    .select()
    .from(contactTakeovers)
    .where(
      and(
        eq(contactTakeovers.claimId, claimId),
        isNull(contactTakeovers.endedAt)
      )
    )
    .limit(1);
  return row ?? null;
}

const signerOf = (row: Row): PersonalSigner => ({
  userId: row.userId,
  name: row.name,
  role: row.role,
  headshotUrl: signerHeadshotUrl(row.name),
});

/** Who has the client contact personally; null: the team, as usual. */
export async function personalSigner(
  claimId: string
): Promise<PersonalSigner | null> {
  const row = await activeRow(db, claimId);
  return row && signerOf(row);
}

/** Why this person cannot send this text; null: they can. */
export async function takeoverProblem(
  claimId: string,
  actorId: string,
  body: string
): Promise<{ signer: PersonalSigner | null; problem: string | null }> {
  const rows: Row[] = await db
    .select()
    .from(contactTakeovers)
    .where(eq(contactTakeovers.claimId, claimId))
    .orderBy(desc(contactTakeovers.startedAt));
  const active = rows.find((r) => !r.endedAt);
  const signer = active ? signerOf(active) : null;
  if (signer && signer.userId !== actorId)
    return {
      signer,
      problem: `${signer.name} has taken over the contact with this client: only they write to them. A manager can end the takeover`,
    };
  if (signer && !isSignedBy(body, signer))
    return {
      signer,
      problem: `You have taken over this client contact: end the text with your name and role (${signer.name}, ${signer.role})`,
    };
  const former = rows.find(
    (r) =>
      r.endedAt &&
      isSignedBy(body, r) &&
      !(signer && signatureOf(signer) === signatureOf(r))
  );
  return {
    signer,
    problem:
      !signer && former
        ? `The text is signed by ${former.name}, whose takeover has ended: change the signature`
        : null,
  };
}

/** The sign-off of every open draft changes with the contact person. */
async function signDrafts(
  tx: Executor,
  claimId: string,
  before: string,
  after: string
): Promise<void> {
  const drafts = await tx
    .select()
    .from(clientUpdateTasks)
    .where(
      and(
        eq(clientUpdateTasks.claimId, claimId),
        eq(clientUpdateTasks.kind, 'client_update_draft'),
        eq(clientUpdateTasks.status, 'open')
      )
    )
    .for('update');
  for (const d of drafts) {
    const body = (d.draftBody ?? '').trimEnd();
    const signed = body.endsWith(`\n${before}`);
    await tx
      .update(clientUpdateTasks)
      .set({
        // A sign-off typed by hand stays; sending then asks for a change.
        ...(signed
          ? { draftBody: body.slice(0, body.length - before.length) + after }
          : {}),
        variables: { ...(d.variables ?? {}), caseManagerSignature: after },
        updatedAt: new Date(),
      })
      .where(eq(clientUpdateTasks.id, d.id));
  }
}

const teamSignature = async () =>
  (await OpsSettingsService.payoutSigner()).caseTeamName;

async function lockedCase(tx: Executor, claimId: string) {
  const [row] = await tx
    .select()
    .from(claimCase)
    .where(eq(claimCase.id, claimId))
    .for('update');
  if (!row) throw new Error('Claim not found');
  return row;
}

const audit = (
  tx: Executor,
  actorId: string,
  action: string,
  claimId: string,
  details: Record<string, unknown>
) =>
  tx.insert(auditLogs).values({
    userId: actorId,
    action,
    resource: 'claim',
    resourceId: claimId,
    details,
  });

/** Ends the active takeover and puts back what stood on the case before. */
async function finish(
  tx: Executor,
  row: Row,
  actorId: string,
  reason: string
): Promise<void> {
  await tx
    .update(contactTakeovers)
    .set({ endedAt: new Date(), endedBy: actorId, endReason: reason })
    .where(eq(contactTakeovers.id, row.id));
  await tx
    .update(claimCase)
    .set({
      communicationOwner: row.previousOwner,
      communicationOwnerEmail: row.previousOwnerEmail,
      caseManagerSignature: row.previousSignature,
      updatedAt: new Date(),
    })
    .where(eq(claimCase.id, row.claimId));
  await signDrafts(
    tx,
    row.claimId,
    signatureOf(row),
    row.previousSignature || (await teamSignature())
  );
  await audit(tx, actorId, 'client_contact_takeover_ended', row.claimId, {
    takeoverId: row.id,
    reason,
  });
}

export interface TakeoverView {
  active: {
    userId: string | null;
    name: string;
    role: string;
    hasPhoto: boolean;
    since: Date;
    reason: string;
  } | null;
  /** What the signed-in person would sign with. */
  you: { name: string | null; role: string };
}

export class ContactTakeover {
  static async view(claimId: string, viewerId: string): Promise<TakeoverView> {
    const row = await activeRow(db, claimId);
    const name = (await people([viewerId])).get(viewerId)?.name ?? null;
    return {
      active: row && {
        userId: row.userId,
        name: row.name,
        role: row.role,
        hasPhoto: !!signerProfile(row.name),
        since: row.startedAt,
        reason: row.reason,
      },
      you: { name, role: signerProfile(name)?.role ?? '' },
    };
  }

  /** The signed-in person takes over; also from somebody who had. */
  static async start(
    claimId: string,
    actor: { id: string; email: string },
    input: { role: string; reason: string }
  ): Promise<void> {
    const name = (await people([actor.id])).get(actor.id)?.name;
    if (!name)
      throw new Error(
        'Your account needs a first and last name: the client reads it'
      );
    const role = input.role.trim();
    const reason = input.reason.trim();
    if (!role || !reason)
      throw new Error('A takeover needs a role and a reason');
    await db.transaction(async (tx: any) => {
      let row = await lockedCase(tx, claimId);
      if (!isClientUpdateCase(row))
        throw new Error('Invalid case: only GPR claims can be taken over');
      const active = await activeRow(tx, claimId);
      if (active?.userId === actor.id)
        throw new Error('Invalid: you have this client contact already');
      if (active) {
        await finish(tx, active, actor.id, reason);
        row = await lockedCase(tx, claimId);
      }
      const [takeover] = await tx
        .insert(contactTakeovers)
        .values({
          claimId,
          userId: actor.id,
          name: name.slice(0, 100),
          role,
          reason,
          previousOwner: row.communicationOwner,
          previousOwnerEmail: row.communicationOwnerEmail,
          previousSignature: row.caseManagerSignature,
        })
        .returning();
      const signature = signatureOf(takeover);
      await tx
        .update(claimCase)
        .set({
          communicationOwner: takeover.name,
          communicationOwnerEmail: actor.email,
          caseManagerSignature: signature,
          updatedAt: new Date(),
        })
        .where(eq(claimCase.id, claimId));
      await signDrafts(
        tx,
        claimId,
        row.caseManagerSignature || (await teamSignature()),
        signature
      );
      await audit(tx, actor.id, 'client_contact_taken_over', claimId, {
        takeoverId: takeover.id,
        name: takeover.name,
        role,
        reason,
        replaced: active?.id ?? null,
      });
    });
  }

  static async end(
    claimId: string,
    actor: { id: string },
    reason: string
  ): Promise<void> {
    await db.transaction(async (tx: any) => {
      await lockedCase(tx, claimId);
      const active = await activeRow(tx, claimId);
      if (!active) throw new Error('Takeover not found');
      await finish(tx, active, actor.id, reason.trim());
    });
  }
}
