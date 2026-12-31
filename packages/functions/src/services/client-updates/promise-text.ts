/**
 * The dates in an e-mail to a client. The same file is in the backend
 * (services/client-updates/promise-text.ts) and the admin app
 * (lib/promise-text.ts), so that staff see while typing what the server will
 * read; promise.test.ts keeps both the same. No imports.
 *
 * `datesIn` finds every date, whatever the words around it: the check when
 * an e-mail is sent (./promise.ts in the backend) stands on it alone.
 * `readPromises` guesses from the words which date is our next update. It
 * only fills in the field and gives hints; it never decides.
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

// ------------------------------------------------ every date in the text

export interface DateFound {
  /** As days; two where "8/1/2027" can be read both ways, none if impossible. */
  isos: string[];
  written: string;
  /** Where it stands in the text. */
  at: number;
  end: number;
  /** "by Friday", "the 14th": one day, but not written as a date. */
  loose?: boolean;
}

/** English and German, long and short. */
const NAMES = [
  'jan(?:uary|uar)?|jaenner|jänner',
  'feb(?:ruary|ruar)?',
  'mar(?:ch)?|märz|maerz|mrz',
  'apr(?:il)?',
  'may|mai',
  'june?|juni',
  'july?|juli',
  'aug(?:ust)?',
  'sept?(?:ember)?',
  'o[ck]t(?:ober)?',
  'nov(?:ember)?',
  'de[cz](?:ember)?',
];
const NAME = `(${NAMES.join('|')})`;
const TH = '(?:st|nd|rd|th)?';
const YEAR = "((?:19|20)\\d{2}\\b|['’]\\d{2}\\b)";
const JOIN = '\\s*(?:-|–|—|/|&|\\band\\b|\\bor\\b|\\bto\\b)\\s*';

const ordinal = (word: string): string => {
  for (let n = 0; n < ORDINALS.length; n++)
    if (new RegExp(`^(?:${ORDINALS[n]})$`, 'i').test(word))
      return String(n + 1);
  return '0';
};

const monthOf = (name: string): number => {
  for (let n = 0; n < NAMES.length; n++)
    if (new RegExp(`^(?:${NAMES[n]})$`, 'i').test(name)) return n + 1;
  return 0;
};

const isoDay = (year: number, month: number, day: number): string | null => {
  const at = new Date(Date.UTC(year, month - 1, day));
  return month >= 1 &&
    month <= 12 &&
    at.getUTCMonth() === month - 1 &&
    at.getUTCDate() === day
    ? at.toISOString().slice(0, 10)
    : null;
};

/** Without a year, the one that brings the day nearest to today. */
function dayOf(
  day: number,
  month: number,
  year: string | undefined,
  today: string
): string | null {
  const now = Number(today.slice(0, 4));
  if (year) {
    const digits = Number(year.replace(/\D/g, ''));
    if (digits > 99) return isoDay(digits, month, day);
    // "12.03.80" is a day of birth.
    return isoDay(
      2000 + digits > now + 20 ? 1900 + digits : 2000 + digits,
      month,
      day
    );
  }
  let best: string | null = null;
  let least = Infinity;
  for (let y = now + 1; y >= now - 1; y--) {
    const iso = isoDay(y, month, day);
    const away = iso ? Math.abs(Date.parse(iso) - Date.parse(today)) : least;
    if (iso && away < least) {
      best = iso;
      least = away;
    }
  }
  return best || isoDay(now + 2, month, day);
}

/** The days of the month in words, "first" to "thirty-first". */
const COUNT =
  'first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth'.split(
    ' '
  );
const ORDINALS = COUNT.concat(
  COUNT.slice(0, 9).map((n) => `twenty[\\s-]${n}`),
  ['thirtieth', 'thirty[\\s-]first']
);
/** From Sunday, as Date counts. */
const WEEKDAYS = [
  'sunday|sonntag',
  'monday|montag',
  'tuesday|dienstag',
  'wednesday|mittwoch',
  'thursday|donnerstag',
  'friday|freitag',
  'saturday|samstag|sonnabend',
];
const DAYNAME = `(?:${WEEKDAYS.join('|')})`;
const UNTIL = '\\s*(?:-|–|—|\\bto\\b|\\bthrough\\b|\\buntil\\b|\\bbis\\b)\\s*';

const plusDays = (iso: string, days: number): string =>
  new Date(Date.parse(iso) + days * 86400000).toISOString().slice(0, 10);

/** "the 14th" followed by this is the day, not "the 14th page". */
const FREE =
  /^\s*(?:$|[.,;:!?)\u2013\u2014-]|(?:at|by|and|or|you|we|i|our|your|the|is|it|if|when|because|as|to|for|with|in|then|latest|of\s+(?:the|this|next)\s+month)\b)/i;
/** "on the 2nd page", "by the 1st of two letters". */
const COUNTED =
  /^\s+(?:pages?|floor|time|line|row|section|part|copy|form|letter|document|attempt|call|reminder|payment|instal?lment|step|month|year|week|quarter|person|child|of\b(?!\s+(?:the|this|next)\s+month\b))/i;

/** "We called you", up to the day: something done, with nothing to come. */
const DONE =
  /(?:^|[.!?,;:\n]|\b(?:and|but|because))\s*(?:we|i|you|they|(?:the|your)\s+(?:pension\s+)?office)\s+(?:called|phoned|rang|spoke|sent|wrote|received|submitted|posted|replied|answered)(?:\s+(?:to|with))?(?:\s+(?:you|them|him|her|it|the\s+(?:pension\s+)?office|(?:the|your)\s+(?:letter|e-?mail|message|documents?|forms?|application|files?)))?(?:\s+again)?\s*$/i;

/**
 * "We called on Monday." Only this plain form: a sentence that also looks
 * ahead, or is put in another way, is asked about.
 */
const isDone = (written: string, before: string, after: string): boolean =>
  !/^(?:by|before|until|till|from|bis)\b|\bnext\b/i.test(written) &&
  DONE.test(before) &&
  /^\s*(?:$|[.!?,;\n)]|(?:and|but|about|morning|afternoon|evening)\b)/i.test(
    after
  ) &&
  !/\b(?:will|shall|going\s+to|next|until|by)\b|['\u2019]ll\b/i.test(
    after.split(/[.!?\n]/)[0]
  );

/** Every day in the text, in the order of the forms below. */
export function datesIn(text: string, today: string): DateFound[] {
  const found: DateFound[] = [];
  let at = 0;
  let end = 0;
  const add = (written: string, isos: (string | null)[], loose?: boolean) => {
    const days: string[] = [];
    for (const iso of isos) if (iso && days.indexOf(iso) < 0) days.push(iso);
    found.push({
      isos: days,
      written: written.replace(/\s+/g, ' ').trim(),
      at,
      end,
      ...(loose ? { loose } : {}),
    });
  };
  const each = (pattern: string, read: (m: RegExpExecArray) => void) => {
    const re = new RegExp(pattern, 'gi');
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      // In the middle of a longer number or word.
      if (/[\wäöü]/i.test(text.charAt(m.index - 1))) {
        re.lastIndex = m.index + 1;
        continue;
      }
      at = m.index;
      end = m.index + m[0].length;
      read(m);
    }
  };
  const named = (
    written: string,
    day: string,
    name: string,
    year: string | undefined
  ) => {
    const n = Number(day);
    if (n >= 1 && n <= 31) add(written, [dayOf(n, monthOf(name), year, today)]);
  };

  // "8 January 2027", "8th of Jan", "8. Januar", "8-Jan-2027", "8 to 11 May"
  each(
    `(?:(\\d{1,2})${TH}\\.?${JOIN})?(\\d{1,2})${TH}(?:\\s+day\\b)?[\\s.-]*(?:of\\s+)?${NAME}\\b(?:[\\s,.-]*${YEAR})?`,
    (m) => {
      // "1. May we ask you ...": the number of a list.
      if (
        !m[4] &&
        /^\d{1,2}\.\s/.test(m[0]) &&
        /(?:^|\n)\s*$/.test(text.slice(0, m.index))
      )
        return;
      if (m[1]) named(`${m[1]} ${m[3]}`, m[1], m[3], m[4]);
      named(m[1] ? `${m[2]} ${m[3]}` : m[0], m[2], m[3], m[4]);
    }
  );
  // "January 8, 2027", "Jan 8th", "January 8 to 11, 2027"
  each(
    `${NAME}\\b\\.?\\s+(?:the\\s+)?(\\d{1,2})${TH}\\b(?:${JOIN}(\\d{1,2})${TH}(?=,?\\s+${YEAR}))?(?:,?\\s+${YEAR})?`,
    (m) => {
      const year = m[5] || m[4];
      named(m[3] ? `${m[1]} ${m[2]}` : m[0], m[2], m[1], year);
      if (m[3]) named(`${m[1]} ${m[3]}`, m[3], m[1], year);
    }
  );
  // "2027-01-08"
  each('((?:19|20)\\d{2})[-/.](\\d{1,2})[-/.](\\d{1,2})(?!\\d)', (m) => {
    const iso = isoDay(Number(m[1]), Number(m[2]), Number(m[3]));
    if (iso) add(m[0], [iso]);
  });
  // The day comes first here; with "/" and "-" it may be the month.
  const numbers = (
    written: string,
    a: string,
    b: string,
    year: string | undefined
  ) => {
    const isos = [dayOf(Number(a), Number(b), year, today)];
    if (!/\./.test(written))
      isos.push(dayOf(Number(b), Number(a), year, today));
    if (isos[0] || isos[1]) add(written, isos);
  };
  // "08.01.2027", "8/1/27"
  each(
    '(\\d{1,2})\\s?([./-])\\s?(\\d{1,2})\\s?\\2\\s?(\\d{4}|\\d{2})(?!\\w)',
    (m) => numbers(m[0], m[1], m[3], m[4])
  );
  // "08.01."
  each('(\\d{1,2})\\.\\s?(\\d{1,2})\\.(?!\\s?\\d)', (m) =>
    numbers(m[0], m[1], m[2], undefined)
  );
  // "by 8/1", "by 8.1"
  each(
    `(?:by|on|before|until|till|bis|zum|am)\\s+(?:the\\s+)?(?:${WEEKDAY},?\\s+)?(\\d{1,2})[./](\\d{1,2})(?![\\d\\w]|[./]\\s?\\d|\\.)`,
    (m) => numbers(m[0], m[1], m[2], undefined)
  );
  // "the fourteenth of January"
  each(
    `(?:the\\s+)?(${ORDINALS.join('|')})\\s+(?:day\\s+)?(?:of\\s+)?${NAME}\\b(?:,?\\s+${YEAR})?`,
    (m) => named(m[0], ordinal(m[1]), m[2], m[3])
  );

  // One day without its date. What stands in a date above is no second one.
  let dates = found.slice();
  const free = () => !dates.some((d) => at < d.end && end > d.at);
  const before = () => text.slice(0, at);
  const after = () => text.slice(end);

  // "tomorrow", "bis morgen"
  each(
    '(?:day\\s+after\\s+tomorrow|tomorrow|übermorgen|uebermorgen|morgen)\\b',
    (m) => {
      if (
        /^morgen$/i.test(m[0]) &&
        /\b(?:guten|heute|am|jeden)\s+$/i.test(before())
      )
        return;
      add(m[0], [plusDays(today, /after|ber/i.test(m[0]) ? 2 : 1)], true);
    }
  );

  // "the 14th", "by 14th", "Thursday the 14th", "by the fourteenth"
  const dayOnly = (m: RegExpExecArray, day: number) => {
    if (day < 1 || day > 31 || !free()) return;
    if (isDone(m[0], before(), after())) return;
    let year = Number(today.slice(0, 4));
    let month = Number(today.slice(5, 7));
    if (/^\s*of\s+next\s+month\b/i.test(after())) month += 1;
    let iso: string | null = null;
    while (!iso || iso <= today) {
      if (month > 12) {
        month -= 12;
        year += 1;
      }
      iso = isoDay(year, month, day);
      month += 1;
    }
    add(m[0], [iso], true);
  };
  each(
    '(?:(by|on|before|until|till|from)\\s+)?(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)\\b',
    (m) => {
      if (m[1] ? !COUNTED.test(after()) : FREE.test(after()))
        dayOnly(m, Number(m[2]));
    }
  );
  each(
    `(?:by|on|before|until|till)\\s+the\\s+(${ORDINALS.join('|')})\\b`,
    (m) => {
      if (FREE.test(after())) dayOnly(m, Number(ordinal(m[1])));
    }
  );
  // "bis zum 14."
  each(
    '(?:bis(?:\\s+zum)?|spätestens\\s+am|am|zum|vor\\s+dem|ab\\s+dem)\\s+(\\d{1,2})\\.(?!\\s?\\d)',
    (m) => dayOnly(m, Number(m[1]))
  );

  // Last: a weekday belongs to the day beside it.
  dates = found.slice();
  // "by Friday", "Next update: Friday", "bis Freitag", "on Fri"
  const weekday = (m: RegExpExecArray, next: string | undefined, n: number) => {
    if (!free() || isDone(m[0], before(), after())) return;
    if (
      /\b(?:last|past|previous|since|every|each|letzten|vergangenen|vorigen|seit|jeden)\s+$/i.test(
        before()
      ) ||
      // Opening hours: "Monday to Friday".
      new RegExp(`${DAYNAME}${UNTIL}$`, 'i').test(before()) ||
      new RegExp(`^${UNTIL}${DAYNAME}\\b`, 'i').test(after())
    )
      return;
    for (const d of dates) {
      // "Friday, 8 January 2027" and "8 January 2027 (Friday)"
      if (
        d.at >= end &&
        /^\.?[\s,(]*(?:(?:the|den|dem|der|on)\s+)?$/i.test(
          text.slice(end, d.at)
        )
      )
        return;
      if (
        d.end <= at &&
        /^[\s,(]*$/.test(text.slice(d.end, at)) &&
        d.isos.some((iso) => new Date(iso).getUTCDay() === n)
      )
        return;
    }
    const first = plusDays(
      today,
      (n - new Date(today).getUTCDay() + 7) % 7 || 7
    );
    // "next Friday" may be the one after.
    add(m[0], next ? [first, plusDays(first, 7)] : [first], true);
  };
  for (let n = 0; n < 7; n++) {
    const day = `(?:${WEEKDAYS[n]})\\b`;
    each(
      `(?:(?:by|on|before|until|till|bis|am|ab)\\s+)?((?:next|nächste[nr]?|naechste[nr]?|kommende[nr]?)\\s+)?${day}`,
      (m) => weekday(m, m[1], n)
    );
    const short = ['Sun', 'Mon', 'Tues?', 'Wed', 'Thu(?:rs?)?', 'Fri', 'Sat'][
      n
    ];
    each(`(?:by|on|before|until|till)\\s+(?:(next)\\s+)?${short}\\b`, (m) =>
      weekday(m, m[1], n)
    );
  }
  return found;
}

/** A time that is no single day: "next week", "in two weeks", "soon". */
export function vagueTime(text: string): boolean {
  if (
    has(
      `\\b(?:this|next)\\s+(?:week|weekend|month|year)\\b|\\bend\\s+of\\s+(?:the\\s+|this\\s+|next\\s+)?(?:week|month|year|${MONTH})|\\bin\\s+the\\s+(?:new\\s+year|(?:next|coming)\\s+(?:few\\s+)?(?:days|weeks))\\b|\\b(?:in|early|mid|late|by)[\\s-]+${MONTH}|\\b(?:within|in)\\s+(?:the\\s+next\\s+)?(?:\\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|a\\s+few|a\\s+couple\\s+of)\\s+(?:(?:working|business)\\s+)?(?:days?|weeks?|months?)\\b|\\bshortly\\b|nächste\\s+Woche|nächsten\\s+Monat|\\bbald\\b|in\\s+Kürze`,
      text
    )
  )
    return true;
  return has('\\bsoon\\b', text.replace(/\bas\s+soon\s+as\b/gi, ''));
}

/** "11 January 2027", with how the text puts it if that differs. */
function dayLabel(iso: string, written: string[]): string {
  const [year, month, day] = iso.split('-').map(Number);
  const long = `${day} ${MONTHS[month - 1]} ${year}`;
  const other = written.filter(
    (w, n) => w.indexOf(long) < 0 && written.indexOf(w) === n
  );
  return other.length
    ? `${long} (${other.map((w) => `"${w}"`).join(', ')})`
    : long;
}

export interface DayAhead {
  iso: string;
  label: string;
  /** The sentences it stands in: an answer is for these words only. */
  words: string;
}

/** The days ahead that a text names and nobody has accounted for. */
export function datesAhead(
  text: string,
  today: string,
  /** The next update, if one is promised. */
  promised?: string | null
): DayAhead[] {
  const ahead: { iso: string; written: string[]; words: string[] }[] = [];
  const dates = datesIn(text, today).sort((a, b) => a.at - b.at);
  for (const date of dates) {
    if (promised && date.isos.indexOf(promised) >= 0) continue;
    const iso = date.isos.filter((d) => d > today)[0];
    if (!iso) continue;
    const [start, end] = sentenceAt(text, date.at);
    const words = text
      .slice(start, Math.max(end, date.end))
      .replace(/\s+/g, ' ')
      .trim();
    const same = ahead.filter((d) => d.iso === iso)[0];
    if (same) {
      same.written.push(date.written);
      same.words.push(words);
    } else ahead.push({ iso, written: [date.written], words: [words] });
  }
  return ahead
    .sort((a, b) => (a.iso < b.iso ? -1 : 1))
    .map((d) => ({
      iso: d.iso,
      label: dayLabel(d.iso, d.written),
      words: d.words.join('\n'),
    }));
}
