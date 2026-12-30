import { describe, expect, it } from 'vitest';
import type { FollowUpItem } from './follow-ups';
import { mergeByClaim, ownerResolver, ownersOf } from './follow-up-owners';

const staff = [
  { id: 's1', email: 'ana@example.com', name: 'Ana Lopez' },
  { id: 's2', email: 'ben@example.com', name: 'Ben Ito' },
  { id: 's3', email: 'ben.b@example.com', name: 'Ben Braun' },
  { id: 's4', email: 'cem@example.com', name: null },
];
const item = (over: Partial<FollowUpItem>): FollowUpItem => ({
  claimId: 'c1',
  claimant: 'Priya Sharma',
  caseType: 'drv_refund',
  lawFirmRef: null,
  pensionOffice: null,
  kind: 'client_update',
  label: 'Update',
  dueDate: '2026-12-10',
  overdueDays: 0,
  owner: 'Ana',
  ...over,
});

describe('owner of a follow-up', () => {
  const ownerOf = ownerResolver(staff);

  it('is one person, however the name was typed', () => {
    for (const text of ['Ana', ' ana  lopez ', 'ANA@example.com'])
      expect(ownerOf(text), text).toEqual({ key: 's1', label: 'Ana Lopez' });
    expect(ownerOf('cem@example.com').label).toBe('cem@example.com');
  });

  it('stays the text when it fits two people or nobody', () => {
    expect(ownerOf('Ben')).toEqual({ key: 'name:ben', label: 'Ben' });
    expect(ownerOf('Law firm')).toEqual({
      key: 'name:law firm',
      label: 'Law firm',
    });
    expect(ownerOf(' ').key).toBe('none');
    expect(ownerOf(null).key).toBe('none');
  });

  it('is in the filter once, "No owner" last', () => {
    const refs = [null, 'Ben Ito', 'Ana', 'Ana Lopez'].map((t) => ({
      ownerRef: ownerOf(t),
    }));
    expect(ownersOf(refs).map((o) => o.label)).toEqual([
      'Ana Lopez',
      'Ben Ito',
      'No owner',
    ]);
  });
});

describe('one row per claim on the client list', () => {
  it('takes the earliest date and keeps every commitment', () => {
    const rows = mergeByClaim([
      item({ kind: 'client_update', dueDate: '2026-12-10' }),
      item({ claimId: 'c2', dueDate: '2026-12-11' }),
      item({ kind: 'customer_task', dueDate: '2026-12-14', label: 'A1002' }),
    ]);
    expect(rows.map((r) => [r.claimId, r.dueDate])).toEqual([
      ['c1', '2026-12-10'],
      ['c2', '2026-12-11'],
    ]);
    expect(rows[0].reasons).toEqual([
      expect.objectContaining({ kind: 'client_update', dueDate: '2026-12-10' }),
      expect.objectContaining({ kind: 'customer_task', label: 'A1002' }),
    ]);
  });
});
