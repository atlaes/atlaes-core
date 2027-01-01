/**
 * Kontenklärungen on made-up cases for tests against PostgreSQL. The storage
 * is replaced: `files` holds what was stored.
 */
import { randomUUID } from 'crypto';
import { expect, vi } from 'vitest';
import * as s3 from '../utils/s3';
import { AuthService } from '../utils/auth';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import account from '../routes/account';
import clarificationsAdmin, {
  accountClarification,
} from '../routes/clarifications';
import clientRequestsAdmin from '../routes/client-requests-admin';
import dispatchesAdmin from '../routes/document-dispatches-admin';
import { letterWorld } from './letters';

export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);
export const CHECKED = [
  'original',
  'record',
  'periods',
  'evidence',
  'deadline',
];
export const inDays = (n: number) => addDaysIso(todayBerlin(), n);
export const ok = (r: { status: number; body: any }) => {
  expect([200, 201], JSON.stringify(r.body)).toContain(r.status);
  return r.body;
};
export const upload = (fields: Record<string, string>, name = 'proof.png') => {
  const form = new FormData();
  form.set('file', new File([PNG], name, { type: 'image/png' }));
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return form;
};
export const activity = (over: object = {}) => ({
  id: randomUUID(),
  kind: 'employment',
  from: '2013',
  to: '2013',
  approximate: false,
  country: 'US',
  institution: 'Test Works',
  address: null,
  notes: null,
  ...over,
});

export function clarificationWorld() {
  const w = letterWorld({
    '/api/account/clarification': accountClarification,
    '/api/account': account,
    '/api/admin/clarifications': clarificationsAdmin,
    '/api/admin/client-requests': clientRequestsAdmin,
    '/api/admin/document-dispatches': dispatchesAdmin,
  });
  const { call, clientLetter } = w;
  type Case = Awaited<ReturnType<typeof w.newCase>>;
  const files = new Map<string, Buffer>();

  /** The client signs in themself. */
  const asClient = (c: Case, method: string, path: string, body?: unknown) =>
    w.callWith(
      AuthService.generateTokens({
        userId: c.userId,
        email: 'client@example.com',
        emailVerified: true,
        role: 'user',
      }).accessToken,
      method,
      `/account/${path}`,
      body
    );
  const mine = (c: Case, method: string, path: string, body?: unknown) =>
    asClient(c, method, `clarification/${path}`, body);
  const staff = (c: Case, method: string, path = '', body?: unknown) =>
    call(
      'case_manager',
      method,
      `/admin/clarifications/claims/${c.id}${path}`,
      body
    );
  const stateOf = async (c: Case) =>
    ok(await staff(c, 'GET')).state.clarification;

  /** A letter of the client on their claim. */
  async function letter(c: Case, text = c.letter): Promise<string> {
    const l = await clientLetter(c, text);
    if (!l.claimId)
      ok(
        await call('case_manager', 'POST', `/admin/letters/${l.id}/assign`, {
          claimId: c.id,
        })
      );
    return l.id;
  }
  async function action(letterId: string): Promise<string> {
    const id = randomUUID();
    ok(
      await call('case_manager', 'POST', `/admin/letters/${letterId}/actions`, {
        id,
        kind: 'start_clarification',
        title: 'Kontenklärung',
        officeDeadline: inDays(60),
      })
    );
    return id;
  }

  /** A letter with the action, the record entered: ready to ask. */
  async function started(c: Case, over: object = {}) {
    const letterId = await letter(c);
    const actionId = await action(letterId);
    ok(
      await staff(c, 'PUT', '/record', {
        scope: 'gaps',
        useA0111: false,
        periods: [
          { from: '2012-01-01', to: '2012-12-31', label: 'Pflichtbeiträge' },
          { from: '2015-01-01', to: '2015-12-31' },
          { from: '2017-01-01', to: '2017-12-31' },
        ],
        intervals: [
          { from: '2013-01-01', to: '2014-12-31', page: 3 },
          {
            from: '2016-01-01',
            to: '2016-12-31',
            evidenceRequest: 'Degree certificate',
          },
        ],
        ...over,
      })
    );
    ok(await staff(c, 'POST', '/excerpt', upload({}, 'record.png')));
    return { letterId, actionId };
  }
  async function asked(c: Case, over: object = {}) {
    const ids = await started(c, over);
    const { state } = ok(
      await staff(c, 'POST', '/send', { checked: CHECKED, dueDate: inDays(14) })
    );
    return {
      ...ids,
      requestId: state.clarification.request.id as string,
    };
  }

  async function confirmPeriods(c: Case, id: string) {
    const { clarification } = ok(await mine(c, 'GET', id));
    for (const p of clarification.periods)
      ok(
        await mine(c, 'PUT', `${id}/periods/${p.id}`, {
          version: p.version,
          answer: 'confirmed',
        })
      );
  }
  async function save(
    c: Case,
    id: string,
    n: number,
    activities: object[],
    over: object = {}
  ) {
    const { clarification } = ok(await mine(c, 'GET', id));
    const i = clarification.intervals[n];
    return mine(c, 'PUT', `${id}/intervals/${i.id}`, {
      version: i.version,
      activities,
      noEvidence: false,
      ...over,
    });
  }

  /** Staff put every open item into German and approve the reply. */
  async function approved(c: Case) {
    const s = await stateOf(c);
    for (const i of [...s.periods, ...s.intervals])
      if (i.status !== 'accepted')
        ok(
          await staff(c, 'POST', `/review/${i.id}`, {
            version: i.version,
            germanText: i.draft.replace(/\[ÜBERSETZEN: (.*?)\]/g, 'Text'),
            evidenceIds: (i.evidence ?? []).map((e: any) => e.id),
          })
        );
    ok(await staff(c, 'POST', '/approve'));
    return stateOf(c);
  }
  const candidates = async (c: Case): Promise<any[]> =>
    ok(
      await call(
        'case_manager',
        'GET',
        `/admin/document-dispatches/claims/${c.id}`
      )
    ).candidates;
  /** Recorded as sent, with a confirmation of its own. */
  const forward = async (c: Case, items: any[]) => {
    const form = new FormData();
    const content = Buffer.concat([PNG, Buffer.from(randomUUID())]);
    form.set('file', new File([content], 'S8003.png', { type: 'image/png' }));
    form.set('purpose', 'proof');
    const { documentId } = ok(
      await call(
        'case_manager',
        'POST',
        `/admin/document-dispatches/claims/${c.id}/files`,
        form
      )
    );
    return ok(
      await call(
        'case_manager',
        'POST',
        `/admin/document-dispatches/claims/${c.id}`,
        {
          key: randomUUID(),
          forwardedOn: todayBerlin(),
          channel: 'portal',
          pensionOffice: 'DRV Test',
          submittedBy: w.ids.case_manager,
          proofIds: [documentId],
          items: items.map((i) => ({
            source: i.source,
            id: i.id,
            label: i.label || 'document',
          })),
        }
      )
    );
  };

  return {
    ...w,
    files,
    asClient,
    mine,
    staff,
    stateOf,
    letter,
    action,
    started,
    asked,
    confirmPeriods,
    save,
    approved,
    candidates,
    forward,
    async start() {
      vi.spyOn(s3, 'uploadFile').mockImplementation(async (key, body) => {
        files.set(key, body);
      });
      vi.spyOn(s3, 'deleteFile').mockImplementation(async (key) => {
        files.delete(key);
      });
      vi.spyOn(s3, 'downloadFile').mockImplementation(async (key) => {
        const file = files.get(key);
        if (!file) throw new Error('No such test file');
        return file;
      });
      vi.spyOn(s3, 'getPresignedUrl').mockImplementation(
        async (key) => `https://files.example/${key}`
      );
      await w.start();
    },
  };
}
