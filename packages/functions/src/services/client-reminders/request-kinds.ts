import type { ClientRequestRow } from '../../drizzle/schema/client-requests';

/**
 * Whether clients get reminder e-mails about the child-raising questionnaire
 * (accepts 'children'). Off until its texts are approved; then set it to
 * true. Staff get their follow-up task either way.
 */
export const REMIND_OF_CHILD_RAISING: boolean = false;

/** Requests of which a reminder e-mail may speak at all. */
export const mayBeReminded = (
  r: Pick<ClientRequestRow, 'accepts'>,
  remindOfChildRaising = REMIND_OF_CHILD_RAISING
): boolean => r.accepts !== 'children' || remindOfChildRaising;
