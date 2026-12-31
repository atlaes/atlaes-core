/**
 * What staff still have to write in a draft. Pure.
 *
 * Handover v1.2 ch. 04: a further interim update has to "acknowledge the
 * delay and describe only the action taken or planned". No wording is given,
 * so a person writes that paragraph; only that something real is there can be
 * checked, not what it says.
 */

import type { ClientUpdateTemplate } from '../../drizzle/schema/client-updates';
import { TEMPLATES } from './emails/templates';

const PLACEHOLDER = [
  /\b(?:TODO|TO-DO|TBD|TBC|TBA|FIXME|XXX+)\b/,
  // The same in small letters, alone on its line.
  /^\W*(?:to-?do|tbd|tbc|tba|fixme|xx+|n\/a|placeholder)\W*$/im,
  /\blorem ipsum\b/i,
  // A line of dots, underscores or question marks.
  /^[ \t]*[.…_?]+[ \t]*$/m,
];

/** Words that stand for a text still to be written. */
export const hasPlaceholderText = (text: string): boolean =>
  PLACEHOLDER.some((p) => p.test(text));

const NEXT: ClientUpdateTemplate[] = ['F1_FUNDS_NEXT', 'F2_DECISION_NEXT'];
const MIN_WORDS = 5;

export const PROGRESS_MISSING =
  'The paragraph about the delay is missing. Write that it takes longer than expected, and what we have done or will do next';

const plain = (s: string) => s.replace(/[’‘]/g, "'").replace(/\s+/g, ' ');
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What a person added to the sentences the template always has. */
function ownWords(template: ClientUpdateTemplate, body: string): string {
  // Not the greeting, and not what follows "Best regards".
  let text = body
    .replace(/[’‘]/g, "'")
    .replace(/\[[^\]\n]*\]|\{\{\w*\}\}/g, ' ')
    .replace(/^\s*(?:Hi|Hello|Dear)\b[^,\n]*,?/i, '')
    .replace(
      /\n[ \t]*(?:(?:Best|Kind|Warm)(?: regards| wishes)?|Regards|Sincerely|Many thanks|Thanks|Thank you)[ \t]*[,.]?[ \t]*\n[\s\S]*$/i,
      ''
    );
  text = plain(text);
  const fixed = TEMPLATES[template].paragraphs
    .filter((p) => !p.startsWith('{{') && !p.startsWith('Hi '))
    .flatMap((p) => plain(p).split(/(?<=[.!?]) /));
  for (const sentence of fixed)
    text = text.replace(
      new RegExp(
        sentence
          .split(/\{\{\w+\}\}/)
          .map(escaped)
          .join('.{1,40}?'),
        'gi'
      ),
      ' '
    );
  return text;
}

/** Why the paragraph a further interim update needs is not there. */
export function progressProblem(
  template: ClientUpdateTemplate,
  body: string
): string | null {
  if (!NEXT.includes(template)) return null;
  const words = ownWords(template, body).match(/\p{L}{2,}/gu) ?? [];
  return words.length < MIN_WORDS ? PROGRESS_MISSING : null;
}
