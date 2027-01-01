/**
 * Keeps open drafts true (handover v1.2 ch. 04, launch task 73): when a
 * verified decision or payment arrives, a call reaches somebody or a planned
 * step passes; on opening the case and right before sending.
 *
 *  - An untouched scheduled draft is written again, or set aside when no
 *    approved text fits.
 *  - A draft staff edited, a template they chose, and a draft with a
 *    caller's sentence are never replaced: they are marked as outdated, and
 *    cannot go out until somebody confirms the text or picks another one.
 *  - Nothing is sent, and the date promised to the client stays.
 *
 * What was there before stays readable: a draft written again keeps the old
 * text in its history (draft-version.ts), one that is set aside keeps its own
 * text, and the audit log says what happened and why.
 *
 * Safe to repeat: a second run finds nothing to change.
 */

import { and, eq, sql } from 'drizzle-orm';
import {
  clientUpdateTasks,
  type ClientUpdateTemplate,
} from '../../drizzle/schema/client-updates';
import { auditLogs } from '../../drizzle/schema/shared';
import { db } from '../../utils/db';
import {
  draftProblem,
  WAITING,
  type TemplateFacts,
} from './applicable-templates';
import type { ClaimCaseRow } from './case-columns';
import { HISTORY, withHistory } from './draft-version';
import { UPDATE_TEXTS } from './emails/update-texts';
import {
  actionAhead,
  mustRewrite,
  outdatedReason,
  type Outdated,
} from './scheduled-choice';
import { CALL_SENTENCE, type TemplateVariables } from './templates';

type DraftRow = typeof clientUpdateTasks.$inferSelect;
type Values = Partial<typeof clientUpdateTasks.$inferInsert>;

/** In a draft's variables, read by the admin app: why it is outdated. */
export const OUTDATED = '__outdated';
export const OUTDATED_KEY = '__outdatedKey';
/** The change a person has confirmed the text against. */
const OUTDATED_OK = '__outdatedConfirmed';
/** Staff picked the template: the engine does not pick another one. */
export const CHOSEN_BY = '__chosenBy';

/** The variables once a person has confirmed the text. */
export function confirmOutdated(variables: TemplateVariables) {
  const { [OUTDATED]: _reason, [OUTDATED_KEY]: key, ...rest } = variables;
  return key ? { ...rest, [OUTDATED_OK]: key } : rest;
}
/** The variables of a text that was just written from what is on file. */
export function dropOutdated(variables: TemplateVariables) {
  const {
    [OUTDATED]: _reason,
    [OUTDATED_KEY]: _key,
    [OUTDATED_OK]: _ok,
    ...rest
  } = variables;
  return rest;
}

/** Open, and nothing in it changed since `draft` was read: text or marks. */
export const unchanged = (draft: DraftRow) =>
  and(
    eq(clientUpdateTasks.id, draft.id),
    eq(clientUpdateTasks.status, 'open'),
    sql`${clientUpdateTasks.templateKey} is not distinct from ${draft.templateKey}::text`,
    sql`${clientUpdateTasks.draftSubject} is not distinct from ${draft.draftSubject}::text`,
    sql`${clientUpdateTasks.draftBody} is not distinct from ${draft.draftBody}::text`,
    sql`${clientUpdateTasks.variables}::jsonb is not distinct from ${draft.variables ? JSON.stringify(draft.variables) : null}::jsonb`
  );

export interface RefreshTools {
  /** A person changed the text or picked what is in it. */
  edited: (draft: DraftRow) => boolean;
  /** The scheduled update of today; null: no approved text fits. */
  write: () => Promise<Values | null>;
  /** The same template with today's values; null: nothing changed. */
  renew: (draft: DraftRow) => Promise<Values | null>;
}

export async function refreshDrafts(
  row: ClaimCaseRow,
  drafts: DraftRow[],
  facts: TemplateFacts,
  tools: RefreshTools,
  /** A call was just logged that reached nobody. */
  opts: { missedCall?: boolean } = {}
): Promise<number> {
  const ahead = actionAhead(row.nextOfficeAction, facts.today);
  let changes = 0;
  const save = async (
    draft: DraftRow,
    values: Values,
    what: string,
    because: string
  ) => {
    const set =
      values.draftBody === undefined
        ? values
        : {
            ...values,
            variables: {
              ...values.variables,
              [HISTORY]: withHistory(draft, because),
            },
          };
    const done = await db
      .update(clientUpdateTasks)
      .set({ ...set, updatedAt: new Date() })
      .where(
        // Not over what staff saved in the meantime.
        unchanged(draft)
      )
      .returning({ id: clientUpdateTasks.id });
    if (!done.length) return;
    changes += 1;
    await db.insert(auditLogs).values({
      userId: null,
      action: 'client_updates_draft_refreshed',
      resource: 'claim',
      resourceId: row.id,
      details: {
        taskId: draft.id,
        what,
        because,
        previousTemplate: draft.templateKey,
        ...(set.draftBody !== undefined || set.status
          ? {
              ...(set.draftBody !== undefined
                ? { template: set.templateKey ?? draft.templateKey }
                : {}),
              previousSubject: draft.draftSubject,
              previousBody: draft.draftBody,
            }
          : {}),
      },
    });
  };

  for (const draft of drafts) {
    if (
      draft.status !== 'open' ||
      draft.kind !== 'client_update_draft' ||
      !['scheduled', 'contact', 'milestone'].includes(draft.trigger)
    )
      continue;
    const vars = draft.variables ?? {};
    const template = draft.templateKey as ClientUpdateTemplate;
    const facing = {
      templateKey: draft.templateKey,
      body: draft.draftBody ?? '',
      statedAction: vars.actionDate ?? undefined,
    };
    const outdated = outdatedReason(facing, facts, ahead);
    const own = !tools.edited(draft) && !vars[CALL_SENTENCE];

    if (own && !vars[CHOSEN_BY] && draft.trigger === 'scheduled') {
      const again =
        mustRewrite(facing, facts, ahead) ||
        (opts.missedCall &&
          facts.missedCall &&
          WAITING.includes(template) &&
          template !== 'CALL_MISSED');
      if (again) {
        const values = await tools.write();
        const misfit = draftProblem(template, facts);
        const because =
          outdated?.reason ??
          (misfit
            ? `The text no longer fits: ${misfit}.`
            : opts.missedCall
              ? 'The last call to the pension office reached nobody.'
              : 'There is news from the pension office since our last update.');
        if (!values)
          await save(
            draft,
            {
              status: 'superseded',
              variables: {
                ...vars,
                __supersededBecause: because,
              },
            },
            'set aside',
            because
          );
        else if (
          values.templateKey !== draft.templateKey ||
          values.draftBody !== draft.draftBody
        )
          await save(draft, values, 'written again', because);
        continue;
      }
    }
    if (own && UPDATE_TEXTS.includes(template)) {
      const values = await tools.renew(draft);
      if (values) {
        await save(
          draft,
          values,
          'dates renewed',
          'A date in the text was no longer the current one.'
        );
        continue;
      }
    }
    // "No decision yet" beside news of an event: the event is told, the
    // rest is no longer true. Untouched, nobody needs it any more.
    if (
      own &&
      !vars[CHOSEN_BY] &&
      draft.trigger !== 'scheduled' &&
      facts.interim &&
      (WAITING.includes(template) || template === 'M5' || template === 'M6A')
    ) {
      const because =
        outdated?.reason ??
        'A decision or a payment arrived, and this text says that none did.';
      await save(
        draft,
        {
          status: 'superseded',
          variables: { ...vars, __supersededBecause: because },
        },
        'set aside',
        because
      );
      continue;
    }
    await mark(draft, vars, outdated, save);
  }
  return changes;
}

async function mark(
  draft: DraftRow,
  vars: TemplateVariables,
  outdated: Outdated | null,
  save: (
    d: DraftRow,
    set: Values,
    what: string,
    because: string
  ) => Promise<void>
) {
  const known = vars[OUTDATED_KEY] ?? null;
  const wanted =
    outdated && outdated.key !== vars[OUTDATED_OK] ? outdated.key : null;
  if (wanted === known) return;
  const { [OUTDATED]: _r, [OUTDATED_KEY]: _k, ...rest } = vars;
  await save(
    draft,
    {
      variables: (wanted
        ? {
            ...rest,
            [OUTDATED]: [outdated!.reason, outdated!.todo]
              .filter(Boolean)
              .join(' '),
            [OUTDATED_KEY]: wanted,
          }
        : rest) as Record<string, string | null>,
    },
    wanted ? 'marked as outdated' : 'no longer outdated',
    wanted ? outdated!.reason : 'The text is true again.'
  );
}
