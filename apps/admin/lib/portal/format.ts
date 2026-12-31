/**
 * Dates, times and numbers of the law-firm portal: German formats and
 * Berlin time, whatever the browser or the computer is set to. No React
 * and no '@/' imports: the backend test run covers this file
 * (packages/functions/src/services/admin-portal-text.test.ts).
 */

type DateInput = string | Date | null | undefined;

const DAY_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

const PARTS = new Intl.DateTimeFormat('de-DE', {
  timeZone: 'Europe/Berlin',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function berlin(v: DateInput) {
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return null;
  const p = Object.fromEntries(
    PARTS.formatToParts(d).map((x) => [x.type, x.value])
  );
  return {
    iso: `${p.year}-${p.month}-${p.day}`,
    day: `${p.day}.${p.month}.${p.year}`,
    time: `${p.hour}:${p.minute} Uhr`,
  };
}

/** "29.12.2026"; a date without a time is never moved to another day. */
export function fmtDate(v: DateInput): string {
  const m = typeof v === 'string' ? v.match(DAY_ONLY) : null;
  if (m) return `${m[3]}.${m[2]}.${m[1]}`;
  return berlin(v)?.day ?? '—';
}

/** "Dienstag, 29. Dezember 2026" for "2026-12-29". */
export function fmtLongDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(d.getTime())
    ? '—'
    : new Intl.DateTimeFormat('de-DE', {
        timeZone: 'UTC',
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }).format(d);
}

/** "29.12.2026, 14:05 Uhr" */
export function fmtDateTime(v: DateInput): string {
  const b = berlin(v);
  return b ? `${b.day}, ${b.time}` : '—';
}

/** "29.12.2026 um 14:05 Uhr" */
export function fmtDateAtTime(v: DateInput): string {
  const b = berlin(v);
  return b ? `${b.day} um ${b.time}` : '—';
}

/** Today's date in Berlin as "YYYY-MM-DD". */
export function todayBerlin(now: Date = new Date()): string {
  return berlin(now)!.iso;
}

/**
 * Parses "TT.MM.JJJJ" (also T.M.JJJJ) into "YYYY-MM-DD"; null when the
 * text is not a real calendar date.
 */
export function parseDotted(text: string): string | null {
  const m = text.trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (!m) return null;
  const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso
    ? iso
    : null;
}

/** "6.768,32" */
export function amountDe(n: number): string {
  return n.toLocaleString('de-DE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** "6.768,32 €" */
export const euro = (n: number): string => `${amountDe(n)} €`;

/** "6768,32": what the copy button gives to the bank's form. */
export const amountCopy = (n: number): string => amountDe(n).replace(/\./g, '');

/** count(1, 'Mandat', 'Mandate') → "1 Mandat" */
export const count = (n: number, one: string, many: string): string =>
  `${n.toLocaleString('de-DE')} ${n === 1 ? one : many}`;

/** "412 KB", "1,4 MB" */
export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  const mb = (n / 1024 / 1024).toLocaleString('de-DE', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  return `${mb} MB`;
}

/** Countdown to the authenticator app's next code (at most 30 seconds). */
export function newCodeIn(ms: number): string {
  const s = Math.max(1, Math.ceil(ms / 1000));
  return `Neuer Code in ${s} ${s === 1 ? 'Sekunde' : 'Sekunden'}`;
}
