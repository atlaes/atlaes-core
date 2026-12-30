import { describe, expect, it } from 'vitest';
import {
  countActions,
  planEmployerImport,
  type ExistingEmployer,
} from './employer-import';

const entry = (
  id: string,
  name: string,
  over: Partial<ExistingEmployer> = {}
): ExistingEmployer => ({
  id,
  name,
  cityHint: null,
  aliases: [],
  seedId: null,
  seedName: name,
  staffEditedAt: null,
  ...over,
});
const HEAD = 'seed_id,employer_name,city_hint,search_aliases\n';
const plan = (rows: string, existing: ExistingEmployer[] = []) =>
  planEmployerImport(HEAD + rows, existing);
const short = (rows: string, existing: ExistingEmployer[] = []) =>
  plan(rows, existing).map((r) => [r.action, r.employerId]);

describe('employer import', () => {
  it('reads the columns by name, aliases split at |', () => {
    const [row] = planEmployerImport(
      '\uFEFFemployer_name;seed_id;search_aliases;city_hint\n"Muster; GmbH";S1;MG| Muster | MG;Köln\n',
      []
    );
    expect(row).toMatchObject({
      action: 'new',
      name: 'Muster; GmbH',
      seedId: 'S1',
      aliases: ['MG', 'Muster'],
      city: 'Köln',
    });
  });

  it('refuses a file without the columns', () => {
    expect(() => planEmployerImport('name,city\nA,B\n', [])).toThrow(/seed_id/);
  });

  it('finds an entry by seed id, first imported name, then name', () => {
    const existing = [
      entry('a', 'New name', { seedId: 'S1' }),
      entry('b', 'Renamed', { seedName: 'Old name' }),
      entry('c', 'By name', { seedName: null }),
    ];
    expect(
      short('S1,Whatever,,\nS2,Old name,,\nS3,by name,,\n', existing)
    ).toEqual([
      ['updated', 'a'],
      ['updated', 'b'],
      ['updated', 'c'],
    ]);
  });

  it('attaches the ids of the original file to rows stored without', () => {
    const file = 'S1,A GmbH,Köln,\nS2,B GmbH,,\n';
    const stored = [
      entry('a', 'A GmbH', { cityHint: 'Köln' }),
      entry('b', 'B GmbH'),
    ];
    expect(plan(file, stored)).toMatchObject([
      { action: 'attached', employerId: 'a', adoptsSeedId: true },
      { action: 'attached', employerId: 'b', adoptsSeedId: true },
    ]);
    const again = stored.map((e, i) => ({ ...e, seedId: `S${i + 1}` }));
    expect(short(file, again)).toEqual([
      ['unchanged', 'a'],
      ['unchanged', 'b'],
    ]);
  });

  it('leaves entries alone that staff changed, renamed ones included', () => {
    const existing = [
      entry('a', 'Corrected GmbH', {
        seedName: 'Corected GmbH',
        aliases: ['Mine'],
        staffEditedAt: new Date(),
      }),
    ];
    const [row] = plan('S1,Corected GmbH,Köln,Theirs\n', existing);
    expect(row).toMatchObject({
      action: 'kept',
      employerId: 'a',
      adoptsSeedId: true,
    });
  });

  it('never merges: another seed id or a taken name is skipped', () => {
    const existing = [
      entry('a', 'Muster GmbH', { seedId: 'S1' }),
      entry('b', 'Other GmbH', { seedId: 'S2' }),
    ];
    const rows = plan('S9,Muster GmbH,,\nS2,muster gmbh,,\n', existing);
    expect(rows.map((r) => r.action)).toEqual(['skipped', 'skipped']);
    expect(rows[0].reason).toMatch(/already exists/);
  });

  it('points out similar names of a new entry', () => {
    const [row] = plan('S1,Amazon Postdam,,\n', [entry('a', 'Amazon Potsdam')]);
    expect(row).toMatchObject({ action: 'new', similar: ['Amazon Potsdam'] });
  });

  it('skips broken rows and counts the rest', () => {
    const rows = plan(
      'S1,A GmbH,,\nS1,B GmbH,,\n,C GmbH,,\nS3,,,\nS4,A GmbH,,\n\n'
    );
    expect(rows.map((r) => r.row)).toEqual([2, 3, 4, 5, 6]);
    expect(countActions(rows)).toEqual({
      new: 1,
      updated: 0,
      attached: 0,
      unchanged: 0,
      kept: 0,
      skipped: 4,
    });
  });
});
