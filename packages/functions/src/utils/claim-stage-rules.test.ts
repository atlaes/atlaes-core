import { expect, it } from 'vitest';
import { stageNotice } from '../../../../apps/admin/lib/claim-stage-rules';

it('says "nothing is scheduled" only after an answer', () => {
  const q = { loaded: false, failed: false, items: 0 };
  expect(stageNotice(q)).toBe('loading');
  expect(stageNotice({ ...q, failed: true })).toBe('error');
  expect(stageNotice({ ...q, loaded: true })).toBe('empty');
  expect(stageNotice({ ...q, loaded: true, items: 2 })).toBeNull();
  // A later refresh failed: what is known stays on the screen.
  expect(stageNotice({ loaded: true, failed: true, items: 1 })).toBeNull();
  // The ATLAES check is known before the rest: still loading.
  expect(stageNotice({ ...q, items: 1 })).toBe('loading');
});
