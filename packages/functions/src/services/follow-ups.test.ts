import { describe, expect, it } from 'vitest';
import {
  SEND_RESPONSE_LABEL,
  shownOfficeAction,
} from './client-updates/case-columns';
import { buildFollowUps, type FollowUpCase } from './follow-ups';

const base: FollowUpCase = {
  id: 'c1',
  firstName: 'Priya',
  lastName: 'Sharma',
  caseType: 'drv_refund',
  lawFirmRef: '06152-26',
  pensionOffice: 'DRV Bund',
  communicationOwner: 'Trixie',
  nextOfficeAction: null,
  nextClientUpdateDue: null,
  decisionReceivedAt: null,
  fundsReceivedAt: null,
  clientUpdateStoppedAt: null,
  draftReady: false,
};

const officeAction = (dueDate: string, status: 'open' | 'done' = 'open') => ({
  id: 'a1',
  type: 'status_enquiry' as const,
  label: 'Call the pension office for a status',
  dueDate,
  owner: 'Karl',
  status,
});

const today = '2026-12-16';

describe('buildFollowUps', () => {
  it('keeps the pension-office and client lists apart', () => {
    const c: FollowUpCase = {
      ...base,
      nextOfficeAction: officeAction('2026-12-15'),
      nextClientUpdateDue: '2026-12-16',
    };
    const office = buildFollowUps([c], 'office', 'due', today);
    const client = buildFollowUps([c], 'client', 'due', today);
    expect(office.map((i) => i.kind)).toEqual(['office_action']);
    expect(office[0]).toMatchObject({ owner: 'Karl', overdueDays: 1 });
    expect(client.map((i) => i.kind)).toEqual(['client_update']);
    expect(client[0]).toMatchObject({ owner: 'Trixie', overdueDays: 0 });
  });

  it('filters by urgency: due (past + today), week, all', () => {
    const cases: FollowUpCase[] = [
      { ...base, id: 'past', nextOfficeAction: officeAction('2026-12-01') },
      { ...base, id: 'today', nextOfficeAction: officeAction(today) },
      { ...base, id: 'soon', nextOfficeAction: officeAction('2026-12-20') },
      { ...base, id: 'later', nextOfficeAction: officeAction('2027-01-30') },
    ];
    const ids = (r: 'due' | 'week' | 'all') =>
      buildFollowUps(cases, 'office', r, today).map((i) => i.claimId);
    expect(ids('due')).toEqual(['past', 'today']);
    expect(ids('week')).toEqual(['past', 'today', 'soon']);
    expect(ids('all')).toEqual(['past', 'today', 'soon', 'later']);
  });

  it('updates off (closed or another service): only explicit follow-ups stay', () => {
    const routine = {
      ...officeAction('2026-12-01'),
      label: 'Contact the pension office to check where the application stands',
    };
    const off: FollowUpCase = {
      ...base,
      updatesOff: true,
      nextOfficeAction: routine,
      nextClientUpdateDue: '2026-12-10',
    };
    expect(buildFollowUps([off], 'office', 'all', today)).toEqual([]);
    expect(buildFollowUps([off], 'client', 'all', today)).toEqual([]);
    expect(
      buildFollowUps([{ ...off, updatesOff: false }], 'office', 'all', today)
    ).toHaveLength(1);
    const explicit = {
      ...off,
      rejected: true,
      nextOfficeAction: officeAction('2026-12-15'),
    };
    expect(
      buildFollowUps([explicit], 'office', 'all', today).map((i) => i.kind)
    ).toEqual(['office_action']);
  });

  it('keeps a planned call when the action it stands beside has ended', () => {
    const kind = { caseType: 'drv_refund', pensionType: null } as const;
    const plannedCall = {
      ...officeAction(today),
      id: 'p1',
      label: 'Call Ms K.',
    };
    const response = {
      ...officeAction('2026-12-10'),
      type: 'send_response' as const,
      label: SEND_RESPONSE_LABEL,
      plannedCall,
    };
    const listed = (status: string, stop: string | null) => {
      const row = {
        ...kind,
        applicationId: null,
        status,
        clientUpdateStopReason: stop,
      } as Parameters<typeof shownOfficeAction>[0];
      return buildFollowUps(
        [
          {
            ...base,
            nextOfficeAction: shownOfficeAction(row, response),
            updatesOff: status !== 'submitted',
            rejected: status === 'rejected',
          },
        ],
        'office',
        'all',
        today
      ).map((i) => i.label);
    };
    expect(listed('submitted', null)).toEqual([
      SEND_RESPONSE_LABEL,
      'Call Ms K.',
    ]);
    // The client stopped: no answer to the office is due any more.
    expect(listed('submitted', 'client_stopped')).toEqual(['Call Ms K.']);
    expect(listed('rejected', 'withdrawal')).toEqual(['Call Ms K.']);
  });

  it('drops done office actions', () => {
    const c = { ...base, nextOfficeAction: officeAction('2026-12-01', 'done') };
    expect(buildFollowUps([c], 'office', 'all', today)).toEqual([]);
  });

  it('chases a missing Bescheid 7 days after the payment value date', () => {
    const c = { ...base, fundsReceivedAt: '2026-12-10' };
    expect(buildFollowUps([c], 'office', 'due', today)).toEqual([]);
    const all = buildFollowUps([c], 'office', 'all', today);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      kind: 'decision_missing',
      dueDate: '2026-12-17',
      overdueDays: -1,
    });
    expect(all[0].label).toContain('10.12.2026');
    expect(
      buildFollowUps([c], 'office', 'due', '2026-12-17').map((i) => i.kind)
    ).toEqual(['decision_missing']);
    // Bescheid on file → nothing to chase.
    expect(
      buildFollowUps(
        [{ ...c, decisionReceivedAt: '2026-12-12' }],
        'office',
        'all',
        today
      )
    ).toEqual([]);
    // GPR escrow: on the outstanding-documents list instead.
    expect(
      buildFollowUps([{ ...c, refundTracked: true }], 'office', 'all', today)
    ).toEqual([]);
  });

  it('lists the scheduled update only while the sequence runs, and open client tasks', () => {
    const c: FollowUpCase = {
      ...base,
      nextClientUpdateDue: '2026-12-10',
      draftReady: true,
      clientRequests: [
        {
          text: 'Upload the certified A1002',
          dueDate: '2026-12-14',
          state: 'open',
          expectedDate: null,
        },
      ],
    };
    const items = buildFollowUps([c], 'client', 'due', today);
    expect(items.map((i) => i.kind)).toEqual([
      'client_update',
      'customer_task',
    ]);
    expect(items[0].label).toContain('draft ready');
    expect(
      buildFollowUps(
        [{ ...c, clientUpdateStoppedAt: '2026-12-11' }],
        'client',
        'due',
        today
      ).map((i) => i.kind)
    ).toEqual(['customer_task']);
    expect(
      buildFollowUps(
        [
          {
            ...c,
            nextClientUpdateDue: null,
            clientRequests: [{ ...c.clientRequests![0], state: 'received' }],
          },
        ],
        'client',
        'due',
        today
      )
    ).toEqual([]);
  });

  it('lists every open request, and waits for the date the client gave', () => {
    const ask = { state: 'open' as const, dueDate: '2026-12-10' };
    const c: FollowUpCase = {
      ...base,
      clientRequests: [
        { ...ask, text: 'Passport', expectedDate: '2026-12-20' },
        { ...ask, text: 'Payslip', expectedDate: null },
      ],
    };
    const on = (day: string) =>
      buildFollowUps([c], 'client', 'due', day).map((i) => i.label);
    expect(on('2026-12-15')).toEqual(['Client task due: Payslip']);
    expect(on('2026-12-20')).toEqual([
      'Client task due: Payslip',
      'Client task due: Passport',
    ]);
  });
});
