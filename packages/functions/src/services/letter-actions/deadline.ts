/**
 * The office deadline of an action, and of the request to the client behind
 * it. Never stored: always worked out here from what each letter says
 * (`countingDeadline`). A letter's own date is kept in one place:
 *
 *   the action's letter  on the request to the client if there is one,
 *                        else on the action
 *   another letter       on its link
 */

import { and, asc, eq, inArray, isNotNull } from 'drizzle-orm';
import { clientRequests } from '../../drizzle/schema/client-requests';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import {
  letterActionLinks,
  letterActions,
  type LetterActionRow,
} from '../../drizzle/schema/letter-actions';
import { letterFacts } from '../../drizzle/schema/letter-texts';
import {
  countingDeadline,
  type LetterDeadline,
} from '../../utils/letter-actions';
import { receivedOn, type LetterRow } from '../drv-letters/filing';
import { isIsoDate, type IsoDate } from '../payout-flow/deadlines';
import type { Executor } from '../staff-tasks/store';
import { actionsExist } from './state';

/** The date on the paper: confirmed by staff, else as read. */
export async function letterDatesOf(
  exec: Executor,
  letters: Pick<
    LetterRow,
    'id' | 'extracted' | 'channel' | 'receivedDate' | 'createdAt'
  >[]
): Promise<Map<string, IsoDate | null>> {
  const facts: { letterId: string; value: unknown }[] = letters.length
    ? await exec
        .select({ letterId: letterFacts.letterId, value: letterFacts.value })
        .from(letterFacts)
        .where(
          and(
            inArray(
              letterFacts.letterId,
              letters.map((l) => l.id)
            ),
            eq(letterFacts.field, 'issue_date')
          )
        )
        .orderBy(asc(letterFacts.decidedAt), asc(letterFacts.id))
    : [];
  const confirmed = new Map(
    facts.map((f) => [f.letterId, (f.value as IsoDate | null) ?? null])
  );
  return new Map(
    letters.map((l) => {
      if (confirmed.has(l.id)) return [l.id, confirmed.get(l.id)!];
      const read = l.extracted?.letterDate ?? null;
      // Misread: nobody receives a letter before it was written.
      return [
        l.id,
        read && isIsoDate(read) && read <= receivedOn(l) ? read : null,
      ];
    })
  );
}

/** What every letter about these actions says, the action's own one first. */
export async function lettersAbout(
  exec: Executor,
  actions: Pick<
    LetterActionRow,
    'id' | 'letterId' | 'officeDeadline' | 'clientRequestId'
  >[]
): Promise<Map<string, LetterDeadline[]>> {
  if (!actions.length) return new Map();
  const requestIds = actions.flatMap((a) => a.clientRequestId ?? []);
  const links: (typeof letterActionLinks.$inferSelect)[] = await exec
    .select()
    .from(letterActionLinks)
    .where(
      inArray(
        letterActionLinks.actionId,
        actions.map((a) => a.id)
      )
    )
    .orderBy(asc(letterActionLinks.createdAt));
  const requests: { id: string; deadline: string | null }[] = requestIds.length
    ? await exec
        .select({
          id: clientRequests.id,
          deadline: clientRequests.officeDeadline,
        })
        .from(clientRequests)
        .where(inArray(clientRequests.id, requestIds))
    : [];
  const letters: LetterRow[] = await exec
    .select()
    .from(lawFirmLetters)
    .where(
      inArray(lawFirmLetters.id, [
        ...new Set([...actions, ...links].map((x) => x.letterId)),
      ])
    );
  const dates = await letterDatesOf(exec, letters);
  const says = (
    letterId: string,
    role: LetterDeadline['role'],
    deadline: string | null
  ): LetterDeadline => {
    const l = letters.find((x) => x.id === letterId);
    return {
      letterId,
      role,
      deadline,
      letterDate: dates.get(letterId) ?? null,
      received: l ? `${receivedOn(l)} ${l.createdAt.toISOString()}` : '',
    };
  };
  return new Map(
    actions.map((a) => {
      const request = requests.find((r) => r.id === a.clientRequestId);
      return [
        a.id,
        [
          says(
            a.letterId,
            'own',
            request ? request.deadline : a.officeDeadline
          ),
          ...links
            .filter((l) => l.actionId === a.id)
            .map((l) => says(l.letterId, l.role, l.deadline)),
        ],
      ];
    })
  );
}

export async function deadlineOf(
  exec: Executor,
  a: LetterActionRow
): Promise<IsoDate | null> {
  const letters = (await lettersAbout(exec, [a])).get(a.id) ?? [];
  return countingDeadline(letters)?.deadline ?? null;
}

/** Of requests to clients, also of those without a letter. */
export async function officeDeadlinesOf(
  exec: Executor,
  requests: { id: string; officeDeadline: string | null }[]
): Promise<Map<string, IsoDate | null>> {
  const out = new Map(requests.map((r) => [r.id, r.officeDeadline]));
  if (!requests.length || !(await actionsExist(exec))) return out;
  const actions: LetterActionRow[] = await exec
    .select()
    .from(letterActions)
    .where(
      and(
        isNotNull(letterActions.clientRequestId),
        inArray(
          letterActions.clientRequestId,
          requests.map((r) => r.id)
        )
      )
    );
  const letters = await lettersAbout(exec, actions);
  for (const a of actions)
    out.set(
      a.clientRequestId!,
      countingDeadline(letters.get(a.id) ?? [])?.deadline ?? null
    );
  return out;
}
