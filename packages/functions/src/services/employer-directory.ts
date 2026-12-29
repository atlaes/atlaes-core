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
function fold(text: string): string {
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

interface IndexedEmployer extends EmployerEntry {
  names: string[];
  aliasNames: string[];
  words: string[];
}

export function indexEmployers(entries: EmployerEntry[]): IndexedEmployer[] {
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

/**
 * Employers whose name, other names or city contain every typed word (from
 * its start). Names that start with the text come first, then other names,
 * then the rest; within a group alphabetical.
 */
export function searchEmployers(
  index: IndexedEmployer[],
  query: string
): EmployerSuggestion[] {
  const q = fold(query);
  const joined = compact(q);
  if (joined.length < MIN_QUERY_LENGTH) return [];
  const terms = q.split(' ');
  const starts = (names: string[]) =>
    names.some((n) => compact(n).startsWith(joined));

  const groups: IndexedEmployer[][] = [[], [], []];
  for (const e of index) {
    if (starts(e.names)) groups[0].push(e);
    else if (starts(e.aliasNames)) groups[1].push(e);
    else if (terms.every((t) => e.words.some((w) => w.startsWith(t))))
      groups[2].push(e);
  }
  return groups
    .flat()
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
