import { parseCsv } from './statement-import/csv';
import {
  indexEmployers,
  matchEmployers,
  type EmployerEntry,
} from './employer-directory';
import { cleanNames } from '../utils/employers';

/**
 * Import of employer suggestions (GPR-Employer-Directory-Seed.csv: seed_id,
 * employer_name, city_hint, search_aliases separated by "|"). Pure: works
 * out what each row would do; services/employer-admin.ts applies it.
 *
 * A row belongs to the entry with its seed id, else to the one first
 * imported under that name, else to the one with that name. Entries staff
 * added or changed are left as they are. Nothing is merged, hidden or
 * deleted, and a new name that looks like an existing one is only pointed
 * out.
 */
export interface ExistingEmployer extends EmployerEntry {
  seedId: string | null;
  seedName: string | null;
  staffEditedAt: Date | null;
}

export type ImportAction =
  | 'new'
  | 'updated'
  /** Nothing changes but the id: the entry had none and gets the file's. */
  | 'attached'
  | 'unchanged'
  | 'kept'
  | 'skipped';

export interface ImportRow {
  /** Line in the file, the heading being 1. */
  row: number;
  action: ImportAction;
  seedId: string;
  name: string;
  city: string | null;
  aliases: string[];
  /** The entry it belongs to; null for a new or skipped row. */
  employerId: string | null;
  /** The entry has no seed id yet and gets this one. */
  adoptsSeedId: boolean;
  /** Why it is skipped. */
  reason: string | null;
  /** New rows: entries with a similar name. */
  similar: string[];
}

export class ImportFileError extends Error {}

const MAX_ROWS = 5000;
/** The comparison is slow; a first import of a whole list goes without. */
const MAX_COMPARED = 200;

const lower = (s: string) => s.toLowerCase();
const sameSet = (a: string[], b: string[]) =>
  a.length === b.length && a.every((x) => b.includes(x));

export function planEmployerImport(
  csv: string,
  existing: ExistingEmployer[]
): ImportRow[] {
  const table = parseCsv(csv);
  const head = (table[0] ?? []).map((h) => lower(h.trim()));
  const at = (column: string) => head.indexOf(column);
  if (at('seed_id') < 0 || at('employer_name') < 0)
    throw new ImportFileError(
      'The file needs the columns seed_id and employer_name.'
    );
  if (table.length - 1 > MAX_ROWS)
    throw new ImportFileError(`The file has more than ${MAX_ROWS} rows.`);

  const bySeedId = new Map(
    existing.flatMap((e) => (e.seedId ? [[e.seedId, e] as const] : []))
  );
  const byId = new Map(existing.map((e) => [e.id, e]));
  const bySeedName = new Map(
    existing.flatMap((e) =>
      e.seedName ? [[lower(e.seedName), e] as const] : []
    )
  );
  const byName = new Map(existing.map((e) => [lower(e.name), e]));
  const index = indexEmployers(existing);

  // Names in use after the rows so far, each with its entry (or new row).
  const names = new Map<string, unknown>(byName);
  const seedIds = new Set<string>();
  const used = new Set<string>();
  let compared = 0;

  return table.slice(1).flatMap((cells, i): ImportRow[] => {
    if (cells.every((c) => !c.trim())) return [];
    const cell = (column: string) => (cells[at(column)] ?? '').trim();
    const seedId = cell('seed_id');
    const name = cell('employer_name').replace(/\s+/g, ' ');
    const city = cell('city_hint') || null;
    const aliases = cleanNames(cell('search_aliases').split('|')).filter(
      (a) => lower(a) !== lower(name)
    );
    const row: ImportRow = {
      row: i + 2,
      action: 'skipped',
      seedId,
      name,
      city,
      aliases,
      employerId: null,
      adoptsSeedId: false,
      reason: null,
      similar: [],
    };
    const skip = (reason: string) => [{ ...row, reason }];

    if (!seedId || !name) return skip('No seed_id or no name');
    if (
      seedId.length > 100 ||
      name.length > 255 ||
      (city?.length ?? 0) > 100 ||
      aliases.some((a) => a.length > 255)
    )
      return skip('A value is too long');
    if (seedIds.has(seedId)) return skip('This seed_id is in the file twice');
    seedIds.add(seedId);

    // An entry with another seed id is another employer, whatever its name.
    const free = (e?: ExistingEmployer) => (e && !e.seedId ? e : undefined);
    const entry =
      bySeedId.get(seedId) ??
      free(byId.get(seedId)) ??
      free(bySeedName.get(lower(name))) ??
      free(byName.get(lower(name)));
    if (entry && used.has(entry.id))
      return skip('Another row of the file belongs to the same entry');

    const holder = names.get(lower(name));
    const nameTaken = holder !== undefined && holder !== entry;
    if (!entry) {
      if (nameTaken) return skip('An entry with this name already exists');
      names.set(lower(name), row);
      const similar =
        compared++ < MAX_COMPARED
          ? matchEmployers(index, name)
              .slice(0, 3)
              .map((e) => e.name)
          : [];
      return [{ ...row, action: 'new', similar }];
    }
    used.add(entry.id);
    const known = {
      ...row,
      employerId: entry.id,
      adoptsSeedId: entry.seedId !== seedId,
    };
    if (entry.staffEditedAt) return [{ ...known, action: 'kept' }];
    if (
      entry.name === name &&
      (entry.cityHint ?? null) === city &&
      sameSet(entry.aliases, aliases)
    )
      return [
        { ...known, action: known.adoptsSeedId ? 'attached' : 'unchanged' },
      ];
    if (nameTaken) return skip('An entry with this name already exists');
    names.delete(lower(entry.name));
    names.set(lower(name), entry);
    return [{ ...known, action: 'updated' }];
  });
}

export type ImportCounts = Record<ImportAction, number>;

export function countActions(rows: ImportRow[]): ImportCounts {
  const counts: ImportCounts = {
    new: 0,
    updated: 0,
    attached: 0,
    unchanged: 0,
    kept: 0,
    skipped: 0,
  };
  for (const r of rows) counts[r.action]++;
  return counts;
}
