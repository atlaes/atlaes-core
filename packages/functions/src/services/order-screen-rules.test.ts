/** Texts of the order card and the free-review line in the staff admin. */
import { describe, expect, it } from 'vitest';
import {
  approvalStop,
  earlyStartText,
  fileTypeOf,
  followUpText,
  showOrderCard,
} from '../../../../apps/admin/lib/order-rules';
import { taskTarget } from '../../../../apps/admin/lib/staff-home-rules';

const none = { order: null, papersMissing: [], uncheckedUploads: [] };
const upload = {
  documentId: 'd',
  label: 'Passport copy',
  fileName: 'p.pdf',
  reason: 'r',
};

describe('order card', () => {
  it('shows only with something to say', () => {
    expect(showOrderCard(none)).toBe(false);
    expect(showOrderCard({ ...none, uncheckedUploads: [upload] })).toBe(true);
    expect(earlyStartText(null)).toBe('not asked');
    expect(earlyStartText(false)).toBe('no');
    expect(fileTypeOf('A.PDF')).toBe('application/pdf');
  });

  it('says why a claim cannot be approved, papers first', () => {
    expect(approvalStop(none)).toBeNull();
    expect(approvalStop({ ...none, uncheckedUploads: [upload] })).toMatch(
      /Verify/
    );
    expect(
      approvalStop({
        ...none,
        papersMissing: [{ role: 'certified_id_form', label: 'A1002' }],
        uncheckedUploads: [upload],
      })
    ).toBe('Still missing: A1002');
  });

  it('opens the upload task at the card', () => {
    expect(
      taskTarget(
        {
          type: 'upload_check',
          source: { type: 'claim_upload', id: 'c1' },
          claim: { id: 'c1' },
          createdByRule: null,
        } as never,
        true
      )
    ).toEqual({ path: '/claims/c1', hash: 'order', label: 'Open upload' });
  });
});

describe('free review line', () => {
  const day = (iso: string | null) => iso ?? '';
  const task = { id: 't', status: 'open', dueDate: '2027-01-05', owner: null };
  it('names owner, due date and who replied', () => {
    expect(
      followUpText(
        { repliedAt: null, followUp: { task, repliedBy: null } },
        day
      )
    ).toEqual(['Owner: nobody yet', 'Due 2027-01-05']);
    expect(
      followUpText(
        {
          repliedAt: '2027-01-04',
          followUp: {
            task: { ...task, status: 'done', owner: 'Staff One' },
            repliedBy: 'Staff Two',
          },
        },
        day
      )
    ).toEqual([
      'Owner: Staff One',
      'Task done',
      'Replied 2027-01-04 by Staff Two',
    ]);
    // Older enquiries: no task, replier unknown.
    expect(
      followUpText(
        { repliedAt: '2026-01-04', followUp: { task: null, repliedBy: null } },
        day
      )
    ).toEqual(['Replied 2026-01-04']);
  });
});
