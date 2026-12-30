/**
 * Where an e-mail to a client promises the next update, and by which date.
 * The same file is in the backend (services/client-updates/promise-text.ts)
 * and the admin app (lib/promise-text.ts), so that staff see while typing
 * what the server will read; promise.test.ts keeps both the same. No imports.
 *
 * Only a sentence in which WE will write counts ("you'll hear from us",
 * "we'll get back to you", "your next update") with "by 8 January 2027".
 * A deadline for the client, what the office will do or the day of a call
 * is no promise. Anything in between is `unclear` and is never guessed.
 */

export interface PromiseFound {
  iso: string;
  /** Where the date stands in the text. */
  at: number;
  length: number;
}

export interface UnclearPromise {
  sentence: string;
  /** Surely about our next update, but the date is not "by 8 January 2027". */
  certain: boolean;
  /** When the date itself can be read. */
  iso: string | null;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const MONTH =
  '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\b';
const WEEKDAY =
  '(?:Mon|Tues?|Wed(?:nes)?|Thu(?:rs)?|Fri|Sat(?:ur)?|Sun)(?:day)?\\b';
const PLAIN = `\\d{1,2} (?:${MONTHS.join('|')}) \\d{4}\\b`;

/** 1: the word before it, 2: what stands between, 3: the date. */
const DATES = `(?:\\b(by|on|before|until|till|than|from|of|dated|since|after|around)\\s+((?:the\\s+|about\\s+|around\\s+)?(?:${WEEKDAY},?\\s+(?:the\\s+)?)?))?(${PLAIN}|\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b\\d{1,2}[./]\\d{1,2}\\b(?:[./]\\d{2,4}\\b)?|\\b\\d{1,2}(?:st|nd|rd|th)?\\.?\\s*(?:of\\s+)?${MONTH}(?:,?\\s+\\d{4}\\b)?|\\b${MONTH}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?\\b(?:,?\\s+\\d{4}\\b)?)`;
/** "by Friday", "next week", "within ten days". */
const VAGUE = `\\b(?:by|before|until|till|on|this|next)\\s+(?:the\\s+)?(?:end\\s+of\\s+)?(?:the\\s+|next\\s+|this\\s+)?(?:${WEEKDAY}|week\\b|weekend\\b|month\\b|tomorrow\\b|today\\b|${MONTH})|\\btomorrow\\b|\\b(?:within|in)\\s+(?:the\\s+next\\s+)?(?:\\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|a\\s+few|a\\s+couple\\s+of)\\s+(?:(?:working|business)\\s+)?(?:days?|weeks?|months?)\\b`;

const WILL = "(?:['’]ll|\\s+will|\\s+shall)\\b";
/** What tells the client that we write again. */
const HEAR = [
  "\\byou(?:['’]ll|\\s+will|\\s+should|\\s+can\\s+expect\\s+to)\\s[^,;]*?\\bhear\\b[^,;]*?\\bfrom\\s+(?:me|us)\\b",
  '\\b(?:your|our|my|the)\\s+(?:first|next)\\s+(?:[a-z]+\\s+)?update\\b(?!\\s+from\\s+(?!me\\b|us\\b))',
  `\\byou${WILL}\\s+(?:also\\s+)?(?:get|receive|have)\\s+(?:an|another|our|my)\\s+(?:[a-z]+\\s+)?update\\b(?!\\s+from\\s+(?!me\\b|us\\b))`,
];
const WRITE =
  '\\b(?:update\\s+you|(?:be|get|stay)\\s+(?:back\\s+)?in\\s+(?:touch|contact)(?!\\s+with\\s+(?!you\\b))|(?:get|come|report|be|write)\\s+back\\s+to\\s+you|(?:write|reply|respond|report|speak|talk)\\s+to\\s+you|(?:contact|inform|call|e-?mail|phone|message|tell|notify)\\s+you|let\\s+you\\s+know|bring\\s+you\\s+up\\s+to\\s+date|keep\\s+you\\s+(?:informed|updated|posted|up\\s+to\\s+date)|(?:give|send)\\s+you\\s+(?:an|another|our|my|the\\s+next)\\s+(?:[a-z]+\\s+)?update)\\b';
/** Somebody else who does something. */
const OTHERS =
  '(?:you|they|he|she|office|DRV|insurance|insurer|employer|company|authority|bank|firm|lawyers?)';

const last = (pattern: string, text: string): RegExpExecArray | null => {
  const re = new RegExp(pattern, 'gi');
  let found: RegExpExecArray | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) found = m;
  return found;
};
const has = (pattern: string, text: string) =>
  new RegExp(pattern, 'i').test(text);

/** We, and not somebody we name, write to the client. */
function weWrite(before: string): 'yes' | 'unclear' | 'no' {
  const will = last(`\\b(\\w+)${WILL}`, before);
  if (!will || !/^(?:I|we)$/i.test(will[1])) return 'no';
  const lead = before.slice(will.index + will[0].length);
  return has(
    '\\b(?:ask|tell|remind|request|have|let|make|get)\\s+(?:the|your|them|him|her)\\b',
    lead
  )
    ? 'unclear'
    : 'yes';
}

type Reading = 'promise' | 'unclear' | null;

/** What the words before a date say about it. */
function readBefore(before: string): Reading {
  let end = -1;
  let reading: Reading = null;
  for (const pattern of HEAR) {
    const m = last(pattern, before);
    if (m && m.index + m[0].length > end) {
      end = m.index + m[0].length;
      reading = 'promise';
    }
  }
  const write = last(WRITE, before);
  if (write && write.index + write[0].length > end) {
    const we = weWrite(before.slice(0, write.index));
    if (we !== 'no') {
      end = write.index + write[0].length;
      reading = we === 'yes' ? 'promise' : 'unclear';
    }
  }
  if (!reading) return null;
  const gap = before.slice(end);
  if (has('\\bplease\\b', gap)) return null;
  // "..., or by", "in any case by": back to our own promise.
  if (/(?:\bor|\bin any case|\bat the latest)[\s,]*$/i.test(gap))
    return reading;
  if (
    has(
      `\\b${OTHERS}(?:${WILL}|\\s+(?:must|should|can|needs?|has|have|expects?|wants?)\\b)`,
      gap
    )
  )
    return has('\\b(?:once|when|if|after|until|as soon as)\\b', gap)
      ? 'unclear'
      : null;
  if (/[,;–—]\s*$/.test(gap)) return reading;
  return has(
    '\\b(?:if|once|when|after|until|unless|whether|what|that|who|how|why|where|as soon as)\\b',
    gap
  )
    ? 'unclear'
    : reading;
}

/** No known wording, but it may be meant as our promise. */
function maybeOurs(before: string): boolean {
  if (has('\\bplease\\b', before)) return false;
  const actor = last(
    `\\b(\\w+)(?:${WILL}|\\s+(?:must|should|needs?|has\\s+to|have\\s+to|expects?)\\b)`,
    before
  );
  if (actor && /^(?:I|we)$/i.test(actor[1]))
    // "We'll call the office again by ..." is our follow-up, not an update.
    return !(
      has(
        `\\b(?:contact|call|phone|ask|remind|chase|write\\s+to|follow\\s+up|in\\s+touch\\s+with|check\\s+with|respond\\s+to|reply\\s+to|send|submit)\\b.*\\b${OTHERS.replace('you|', '')}\\b`,
        before.slice(actor.index)
      ) && !has('\\byou\\b', before.slice(actor.index))
    );
  return (
    has('\\b(?:update|news)\\b', before) &&
    has(
      "(?:\\bwill\\b|['’]ll\\b|\\b(?:due|expect|follows?|next)\\b)",
      before
    ) &&
    !has(`\\b${OTHERS.replace('you|', '')}\\b`, before)
  );
}

function isoOf(date: string): string | null {
  let year = 0;
  let month = 0;
  let day = 0;
  let m = /^(\d{1,2}) ([a-z]+) (\d{4})$/i.exec(date);
  if (m) {
    const name = m[2].toLowerCase();
    month = MONTHS.map((n) => n.toLowerCase()).indexOf(name) + 1;
    day = Number(m[1]);
    year = Number(m[3]);
  } else if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date))) {
    year = Number(m[1]);
    month = Number(m[2]);
    day = Number(m[3]);
  }
  if (!month) return null;
  const at = new Date(Date.UTC(year, month - 1, day));
  // "31 February" is read as a day in March.
  return at.getUTCMonth() === month - 1 && at.getUTCDate() === day
    ? at.toISOString().slice(0, 10)
    : null;
}

/** Start and end of the sentence around a place in the text. */
function sentenceAt(body: string, at: number): [number, number] {
  const re =
    /[.!?]["”)]*\s+(?=[A-Z0-9"“(])|\n\s*\n|\n(?=\s*(?:\d+\.|[-•*])\s)/g;
  let start = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    // "on 8. January": the dot belongs to the date.
    if (/\d\.\s*$/.test(body.slice(0, m.index + 1)) && m[0][0] === '.') {
      const day = /\b\d{1,2}\.$/.test(body.slice(0, m.index + 1));
      const next = body.slice(m.index + m[0].length);
      if (day && new RegExp(`^${MONTH}`, 'i').test(next)) continue;
    }
    if (m.index + m[0].length > at) return [start, m.index + 1];
    start = m.index + m[0].length;
  }
  return [start, body.length];
}

export function readPromises(body: string): {
  promises: PromiseFound[];
  unclear: UnclearPromise[];
} {
  const promises: PromiseFound[] = [];
  const unclear: UnclearPromise[] = [];
  const add = (at: number, certain: boolean, iso: string | null) => {
    const [start, end] = sentenceAt(body, at);
    unclear.push({
      sentence: body.slice(start, end).replace(/\s+/g, ' ').trim(),
      certain,
      iso,
    });
  };

  const dates = new RegExp(DATES, 'gi');
  let m: RegExpExecArray | null;
  while ((m = dates.exec(body))) {
    const word = (m[1] || '').toLowerCase();
    // "our letter of 2 January", and "24/7".
    if (/^(?:from|of|dated|since)$/.test(word)) continue;
    if (!word && /^\d{1,2}[./]/.test(m[3])) continue;
    const before = body.slice(sentenceAt(body, m.index)[0], m.index);
    const reading = readBefore(before);
    const iso = isoOf(m[3]);
    if (!reading) {
      if (word && maybeOurs(before)) add(m.index, false, iso);
      continue;
    }
    // With the weekday, so that a new date does not keep the old one.
    const length = (m[2] || '').length + m[3].length;
    const at = m.index + m[0].length - length;
    if (
      reading === 'promise' &&
      word === 'by' &&
      iso &&
      new RegExp(`^${PLAIN}$`, 'i').test(m[3])
    )
      promises.push({ iso, at, length });
    else
      add(
        m.index,
        reading === 'promise' &&
          word !== 'after' &&
          !(word !== 'by' && has('\\b(?:about|regarding|for)\\b', before)),
        iso
      );
  }

  const vague = new RegExp(VAGUE, 'gi');
  while ((m = vague.exec(body))) {
    // The date itself was read above ("by Friday, 8 January 2027").
    if (new RegExp(`^${DATES}`, 'i').test(body.slice(m.index))) continue;
    const before = body.slice(sentenceAt(body, m.index)[0], m.index);
    if (readBefore(before)) add(m.index, false, null);
  }
  return { promises, unclear };
}
