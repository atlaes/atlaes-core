import { describe, expect, it } from 'vitest';
import {
  mayComplete,
  taskNoteHint,
} from '../../../../apps/admin/lib/payout-task-rules';

describe('completing a payout task', () => {
  it('needs a note only where it settles money', () => {
    const plain = { managerCapability: null };
    expect(taskNoteHint(plain)).toMatch(/optional/);
    expect(mayComplete(plain, '')).toBe(true);
    const settles = { managerCapability: 'payout_hold.release' };
    expect(taskNoteHint(settles)).toMatch(/required/);
    expect(mayComplete(settles, '  ')).toBe(false);
    expect(mayComplete(settles, 'Sent back')).toBe(true);
  });
});
