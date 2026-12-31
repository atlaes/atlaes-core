/**
 * Which draft staff had in front of them: a save, a confirmation and a send
 * carry it, and are refused when the draft was written again since. Not the
 * time of the last change: marking a draft as outdated leaves its text alone.
 */

import { createHash } from 'node:crypto';

export const draftVersion = (draft: {
  templateKey: string | null;
  draftSubject: string | null;
  draftBody: string | null;
}): string =>
  createHash('sha256')
    .update(
      JSON.stringify([draft.templateKey, draft.draftSubject, draft.draftBody])
    )
    .digest('hex')
    .slice(0, 20);

export const DRAFT_CHANGED =
  'This draft was changed in the meantime, for example because of news on the case. Nothing was saved or sent: copy your own text, reload the page and check the new draft';

/** What the engine changed in a draft: the text before, when and why. */
export const HISTORY = '__history';

export interface HistoryEntry {
  at: string;
  because: string;
  templateKey: string | null;
  subject: string | null;
  body: string | null;
}

export function historyOf(
  variables: Record<string, string | null | undefined> | null
): HistoryEntry[] {
  try {
    const list = JSON.parse(variables?.[HISTORY] ?? '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** The history with the text `draft` has now, before it is replaced. */
export const withHistory = (
  draft: {
    variables: Record<string, string | null> | null;
    templateKey: string | null;
    draftSubject: string | null;
    draftBody: string | null;
  },
  because: string,
  at: Date = new Date()
): string =>
  JSON.stringify([
    ...historyOf(draft.variables),
    {
      at: at.toISOString(),
      because,
      templateKey: draft.templateKey,
      subject: draft.draftSubject,
      body: draft.draftBody,
    } satisfies HistoryEntry,
  ]);
