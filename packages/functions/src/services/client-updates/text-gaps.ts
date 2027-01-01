/**
 * What staff still have to write in a draft. Pure.
 *
 * Handover v1.2 ch. 07: a further interim update has to "acknowledge the
 * delay and describe only the action taken or planned". No wording is given,
 * so a person writes that paragraph. What can be checked is that each part of
 * the text has a paragraph of its own (the delay, what is still open, when the
 * client hears from us) and that it is no filler; not what it says. The
 * further update about the money has no sentence about what is still open, so
 * nothing is asked about that.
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
  // "bla bla bla"
  /(?<!\p{L})(\p{L}{2,})(?:[\s.,…-]+\1(?!\p{L})){2}/iu,
];

/** Words that stand for a text still to be written. */
export const hasPlaceholderText = (text: string): boolean =>
  PLACEHOLDER.some((p) => p.test(text));

const NEXT: ClientUpdateTemplate[] = ['F1_FUNDS_NEXT', 'F2_DECISION_NEXT'];
const MIN_WORDS = 5;

export const PROGRESS_MISSING =
  'The paragraph about the delay is missing or too short. Write that it takes longer than expected, and what we have done or will do next';
const ITEM_MISSING: Partial<Record<ClientUpdateTemplate, string>> = {
  F1_FUNDS_NEXT:
    'The paragraph that says we are waiting for the written decision is missing',
};
const PROMISE_MISSING =
  'The paragraph that says when the client hears from us again is missing';
const NOT_APART =
  'The delay, the item we are waiting for and the next update each need a paragraph of their own';
const DELAY_NOT_APART =
  'The delay and the next update each need a paragraph of their own';

const ITEM: Partial<Record<ClientUpdateTemplate, RegExp>> = {
  F1_FUNDS_NEXT: /\b(?:decision|letter|notice|bescheid)\b/i,
};
const PROMISE =
  /\b(?:in touch|hear from (?:us|me)|(?:update|write|contact|e-?mail) you|\d{1,2} \p{L}+ \d{4})\b/iu;

const GREETING = /^\s*(?:Hi|Hello|Dear)\b[^\n]*/i;
const CLOSING =
  /\n[ \t]*(?:(?:Best|Kind|Warm)(?: regards| wishes)?|All the best|Yours(?: sincerely)?|Regards|Sincerely|Many thanks|Thanks|Thank you)[ \t]*[,.]?[ \t]*\n[\s\S]*$/i;

const MONTH =
  /^(?:january|february|march|april|may|june|july|august|september|october|november|december)$/;
const words = (s: string): string[] =>
  (s.toLowerCase().match(/\p{L}{2,}/gu) ?? []).filter((w) => !MONTH.test(w));
const sentences = (s: string) => s.split(/(?<=[.!?])\s+/);
/** The words that carry a sentence. */
const strong = (s: string) => [
  ...new Set(words(s).filter((w) => w.length > 3)),
];

/** "Nothing you need to do", in whatever words. */
const NOTHING =
  /\b(?:nothing|anything|no action)\b.*\b(?:do|need|needed|required)\b|\b(?:do|need)\b.*\b(?:nothing|anything)\b/i;
/** An instruction to the writer, not a sentence for the client. */
const INSTRUCTION =
  /^\W*(?:please )?(?:acknowledge|describe|explain|write|add|insert|type|fill|enter|say)\b/i;

/** What a person wrote themselves in a paragraph, without the fixed text. */
function ownWords(paragraph: string, fixed: string[]): Set<string> {
  const own = sentences(paragraph).filter((s) => {
    if (NOTHING.test(s) || INSTRUCTION.test(s)) return false;
    const mine = strong(s);
    // The template's sentence, or that sentence in slightly other words.
    return !fixed.some((f) => {
      const has = words(f);
      return (
        mine.length > 0 &&
        mine.filter((w) => has.includes(w)).length / mine.length >= 0.7
      );
    });
  });
  return new Set(words(own.join(' ')));
}

/** Which part of a further interim update is not there; null: all are. */
export function progressProblem(
  template: ClientUpdateTemplate,
  body: string
): string | null {
  if (!NEXT.includes(template)) return null;
  const parts = body
    .replace(/[’‘]/g, "'")
    .replace(GREETING, '')
    .replace(CLOSING, '')
    .replace(/\[[^\]\n]*\]|\{\{\w*\}\}/g, ' ')
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => p && !hasPlaceholderText(p));
  const itemWords = ITEM[template];
  // The announcement is not to be repeated: its sentences do not count.
  const fixed = [
    ...TEMPLATES[template].paragraphs,
    ...(template === 'F2_DECISION_NEXT'
      ? TEMPLATES.F2_DECISION.paragraphs
      : []),
  ]
    .filter((p) => !p.startsWith('{{') && !p.startsWith('Hi '))
    .flatMap(sentences);
  const delay = parts.filter((p) => ownWords(p, fixed).size >= MIN_WORDS);
  const promise = parts.filter((p) => PROMISE.test(p));
  if (!delay.length) return PROGRESS_MISSING;
  const item = itemWords ? parts.filter((p) => itemWords.test(p)) : [];
  if (itemWords && !item.length) return ITEM_MISSING[template]!;
  if (!promise.length) return PROMISE_MISSING;
  if (!itemWords)
    return delay.some((d) => promise.some((p) => p !== d))
      ? null
      : DELAY_NOT_APART;
  const apart = delay.some((d) =>
    item.some((i) => i !== d && promise.some((p) => p !== d && p !== i))
  );
  return apart ? null : NOT_APART;
}
