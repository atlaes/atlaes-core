/**
 * The two places where E3 ("Requested documents sent to the office") does
 * not fit as it stands: the client did not send all of it, or the case has
 * no next update to announce.
 */

import type { ClientUpdateTemplate } from '../../../drizzle/schema/client-updates';

/** In a draft's variables, set when the forwarding is recorded. */
export const SENT_FROM_FILE = '__sentFromFile';
export const NO_NEXT_UPDATE = '__noNextUpdate';

const FROM_FILE =
  'We sent the following to {{pensionOffice}} on {{date}}: {{documents}}.';

export function e3Paragraphs(
  template: ClientUpdateTemplate,
  paragraphs: string[],
  variables: Record<string, string | null | undefined>
): string[] {
  if (template !== 'E3') return paragraphs;
  return paragraphs
    .filter(
      (p) =>
        variables[NO_NEXT_UPDATE] !== 'true' ||
        !p.includes('{{customerUpdateDate}}')
    )
    .map((p) =>
      variables[SENT_FROM_FILE] === 'true' && p.includes('{{documents}}')
        ? FROM_FILE
        : p
    );
}
