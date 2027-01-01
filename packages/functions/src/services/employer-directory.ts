import { eq } from 'drizzle-orm';
import { db } from '../utils/db';
import { employers } from '../drizzle/schema/shared';

/**
 * Suggestions for the employer question of the GPR and CompanyPension
 * intake (shared.employers, migration 0062). They only help with typing:
 * clients may enter any name or none, and a listed employer is no evidence
 * of pension entitlement, so nothing else may read a match from here.
 */
export interface EmployerEntry {
  id: string;
  name: string;
  cityHint: string | null;
  aliases: string[];
}

export interface EmployerSuggestion {
  id: string;
  name: string;
  city: string | null;
}

export const MIN_QUERY_LENGTH = 2;
export const MAX_SUGGESTIONS = 8;

const UMLAUTS: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue' };

/** Lower case, no accents, punctuation as spaces: "Bühler & Co." → "buhler co". */
export function fold(text: string): string {
  return text
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** The spellings a name is found by: "München" as "munchen" and "muenchen". */
function spellings(text: string): string[] {
  const plain = fold(text);
  const spelledOut = fold(
    text
      .normalize('NFC')
      .toLowerCase()
      .replace(/[äöü]/g, (c) => UMLAUTS[c])
  );
  return plain === spelledOut ? [plain] : [plain, spelledOut];
}

const compact = (text: string) => text.replace(/ /g, '');

export interface IndexedEmployer extends EmployerEntry {
  names: string[];
  aliasNames: string[];
  words: string[];
}

export function indexEmployers<T extends EmployerEntry>(
  entries: T[]
): (T & IndexedEmployer)[] {
  return entries
    .map((e) => {
      const names = spellings(e.name);
      const aliasNames = e.aliases.flatMap(spellings);
      const words = [
        ...names,
        ...aliasNames,
        ...(e.cityHint ? spellings(e.cityHint) : []),
      ].flatMap((s) => s.split(' '));
      return { ...e, names, aliasNames, words };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

/** Letters somebody may get wrong in a word of this length. */
function typosAllowed(word: string): number {
  if (word.length < 4 || /\d/.test(word)) return 0;
  return word.length < 8 ? 1 : 2;
}

/**
 * Typing errors between a typed word and the start of another one: a
 * letter wrong, missing, extra, or two swapped. Above `max`: max + 1.
 */
function typos(typed: string, word: string, max: number): number {
  // In short words another first letter makes another word: Bank, Tank.
  if (typed.length < 6 && typed[0] !== word[0]) return max + 1;
  if (word.length < typed.length - max) return max + 1;
  const target = word.slice(0, typed.length + max);
  let before: number[] = [];
  let row = Array.from({ length: target.length + 1 }, (_, j) => j);
  for (let i = 1; i <= typed.length; i++) {
    const next = [i];
    for (let j = 1; j <= target.length; j++) {
      const same = typed[i - 1] === target[j - 1];
      next[j] = Math.min(
        row[j] + 1,
        next[j - 1] + 1,
        row[j - 1] + (same ? 0 : 1)
      );
      if (
        i > 1 &&
        j > 1 &&
        typed[i - 1] === target[j - 2] &&
        typed[i - 2] === target[j - 1]
      )
        next[j] = Math.min(next[j], before[j - 2] + 1);
    }
    if (Math.min(...next) > max) return max + 1;
    before = row;
    row = next;
  }
  // The typed word may be the start of a longer one.
  return Math.min(max + 1, ...row);
}

/** Typing errors over all typed words, or null: one of them is not there. */
function distance(e: IndexedEmployer, terms: string[]): number | null {
  let total = 0;
  for (const term of terms) {
    const max = typosAllowed(term);
    let best = max + 1;
    for (const word of e.words) {
      if (word.startsWith(term)) best = 0;
      else if (max) best = Math.min(best, typos(term, word, max));
      if (!best) break;
    }
    if (best > max) return null;
    total += best;
  }
  return total;
}

/** With this many exact matches the text is taken as spelled right. */
const ENOUGH_MATCHES = 3;

/**
 * Employers whose name, other names or city contain every typed word (from
 * its start). Names that start with the text come first, then other names,
 * then the rest; within a group alphabetical. If that finds next to
 * nothing, names with a typing error in the text follow, the closest first.
 * They are suggestions only: nothing is ever matched on its own.
 */
export function matchEmployers<T extends IndexedEmployer>(
  index: T[],
  query: string
): T[] {
  const q = fold(query);
  const joined = compact(q);
  if (joined.length < MIN_QUERY_LENGTH) return [];
  const terms = q.split(' ');
  const starts = (names: string[]) =>
    names.some((n) => compact(n).startsWith(joined));

  const groups: T[][] = [[], [], []];
  for (const e of index) {
    if (starts(e.names)) groups[0].push(e);
    else if (starts(e.aliasNames)) groups[1].push(e);
    else if (terms.every((t) => e.words.some((w) => w.startsWith(t))))
      groups[2].push(e);
  }
  const exact = groups.flat();
  if (exact.length >= ENOUGH_MATCHES) return exact;
  const found = new Set<T>(exact);
  const close = index
    .filter((e) => !found.has(e))
    .flatMap((e) => {
      const errors = distance(e, terms);
      return errors === null ? [] : [{ e, errors }];
    })
    .sort((a, b) => a.errors - b.errors);
  return [...exact, ...close.map((c) => c.e)];
}

/** The first few matches, as the forms show them. */
export function searchEmployers(
  index: IndexedEmployer[],
  query: string
): EmployerSuggestion[] {
  return matchEmployers(index, query)
    .slice(0, MAX_SUGGESTIONS)
    .map((e) => ({ id: e.id, name: e.name, city: e.cityHint }));
}

/** Edits to the directory show up in the forms within this time. */
const CACHE_MS = 5 * 60 * 1000;
let cached: { at: number; index: Promise<IndexedEmployer[]> } | null = null;

export function clearEmployerCache(): void {
  cached = null;
}

async function loadIndex(): Promise<IndexedEmployer[]> {
  const rows = await db
    .select({
      id: employers.id,
      name: employers.name,
      cityHint: employers.cityHint,
      aliases: employers.aliases,
    })
    .from(employers)
    .where(eq(employers.isActive, true));
  return indexEmployers(rows);
}

export async function suggestEmployers(
  query: string
): Promise<EmployerSuggestion[]> {
  const now = Date.now();
  if (!cached || now - cached.at > CACHE_MS) {
    const entry = { at: now, index: loadIndex() };
    cached = entry;
    // A failed load must not stay cached.
    entry.index.catch(() => {
      if (cached === entry) cached = null;
    });
  }
  return searchEmployers(await cached.index, query);
}
