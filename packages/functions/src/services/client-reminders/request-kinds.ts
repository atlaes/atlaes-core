import type { ClientRequestRow } from '../../drizzle/schema/client-requests';

/**
 * Whether clients get reminder e-mails about the questions of a
 * Kontenklärung (accepts 'questions'). Off until its texts are approved;
 * then set it to true. Staff get their follow-up task either way.
 */
export const REMIND_OF_CLARIFICATION: boolean = false;

/** The same for the child-raising questionnaire (accepts 'children'). */
export const REMIND_OF_CHILD_RAISING: boolean = false;

/** Requests of which a reminder e-mail may speak at all. */
export const mayBeReminded = (
  r: Pick<ClientRequestRow, 'accepts'>,
  remind = r.accepts === 'questions'
    ? REMIND_OF_CLARIFICATION
    : r.accepts === 'children'
      ? REMIND_OF_CHILD_RAISING
      : true
): boolean => remind;
