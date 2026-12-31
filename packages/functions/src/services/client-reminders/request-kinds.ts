import type { ClientRequestRow } from '../../drizzle/schema/client-requests';

/**
 * Whether clients get reminder e-mails about the questions of a
 * Kontenklärung (accepts 'questions'). Off until its texts are approved;
 * then set it to true. Staff get their follow-up task either way.
 */
export const REMIND_OF_CLARIFICATION: boolean = false;

/** Requests of which a reminder e-mail may speak at all. */
export const mayBeReminded = (
  r: Pick<ClientRequestRow, 'accepts'>,
  remindOfClarification = REMIND_OF_CLARIFICATION
): boolean => r.accepts !== 'questions' || remindOfClarification;
