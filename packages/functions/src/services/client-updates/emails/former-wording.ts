/**
 * Wording of drafts written before 2 Jan 2027. A draft nobody changed has to
 * be recognised as such after a template was reworded: otherwise the engine
 * takes it for a text of staff and no longer replaces it. Pure.
 */

import { FUNDS_MISSING } from './update-texts';

/** The slot for the reviewer's role in an open draft. */
export const ROLE_PLACEHOLDER = '[senior case manager / managing director]';
const FORMER_ROLE_PLACEHOLDER =
  '[head of customer service / managing director]';

export const withCurrentRoles = (text: string): string =>
  text.split(FORMER_ROLE_PLACEHOLDER).join(ROLE_PLACEHOLDER);

/** The text of a draft as the templates of today would put it. */
export function inCurrentWording(draft: {
  templateKey: string | null;
  draftBody: string | null;
}): string | null {
  if (draft.draftBody === null) return null;
  const body = withCurrentRoles(draft.draftBody);
  return draft.templateKey === 'F2_DECISION_NEXT'
    ? body.replace(`${FUNDS_MISSING}\n\n`, '')
    : body;
}
