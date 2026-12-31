import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import {
  RETENTION_CLASSES,
  RETENTION_CLASS_KEYS,
  type RetentionClass,
} from './privacy-periods';
import { missingForCompletion, requestTaskDue } from './privacy-requests';
import {
  addMonthsIso,
  cadenceOf,
  cadencesDue,
  closureProblem,
  evaluate,
  keepUntil,
  periodKey,
  recheckItem,
  type Candidate,
  type ClosureFacts,
  type Periods,
} from './retention-rules';

const periods = Object.fromEntries(
  RETENTION_CLASS_KEYS.map((k) => [
    k,
    {
      amount: RETENTION_CLASSES[k].amount,
      unit: RETENTION_CLASSES[k].unit,
      confirmed: false,
    },
  ])
) as Periods;
const until = (cls: RetentionClass, on: string) =>
  keepUntil(cls, on, periods[cls]);

const candidate = (over: Partial<Candidate> = {}): Candidate => ({
  class: 'contract_identity',
  subjectType: 'claim',
  subjectId: 'c1',
  clockBasis: 'closure_recorded',
  clockOn: '2026-01-10',
  records: [{ table: 'shared.documents', ids: ['d1'] }],
  exclusions: [],
  ...over,
});
const run = (c: Candidate, asOf: string) =>
  evaluate([c], periods, cadenceOf(periods[c.class]), asOf);

describe('how long a record is kept', () => {
  it('12 months run from the day itself, without a rounding to the year', () => {
    expect(until('prospect_email', '2026-03-15')).toBe('2027-03-15');
    expect(until('account_uploads', '2026-03-15')).toBe('2027-03-15');
    expect(until('contract_identity', '2026-03-15')).toBe('2027-03-15');
    expect(until('account_data', '2026-03-15')).toBe('2029-03-15');
  });

  it('longer periods of a contract run from the end of the year', () => {
    expect(until('contract_case', '2026-03-15')).toBe('2029-12-31');
    expect(until('contract_correspondence', '2026-12-31')).toBe('2032-12-31');
    expect(until('accounting', '2026-01-01')).toBe('2034-12-31');
  });

  it('a day that does not exist becomes the end of the month', () => {
    expect(addMonthsIso('2028-02-29', 12)).toBe('2029-02-28');
    expect(addMonthsIso('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonthsIso('2026-01-31', 2)).toBe('2026-03-31');
    expect(addMonthsIso('2026-11-30', 3)).toBe('2027-02-28');
  });

  it('short periods are looked at every quarter, long ones in January', () => {
    expect(
      RETENTION_CLASS_KEYS.filter((k) => cadenceOf(periods[k]) === 'quarterly')
    ).toEqual(['prospect_email', 'account_uploads', 'contract_identity']);
    expect(cadencesDue('2027-01-31')).toEqual(['quarterly', 'annual']);
    expect(cadencesDue('2027-02-01')).toEqual(['quarterly']);
    expect(periodKey('quarterly', '2027-04-01')).toBe('2027-Q2');
    expect(periodKey('annual', '2027-04-01')).toBe('2027');
  });
});

describe('what a trial run lists', () => {
  it('only what is over: the last day still counts', () => {
    expect(run(candidate(), '2027-01-10')).toEqual([]);
    expect(run(candidate(), '2027-01-11')[0]).toMatchObject({
      key: 'contract_identity:claim:c1',
      keepUntil: '2027-01-10',
      state: 'eligible',
    });
  });

  it('what is protected, with the reason', () => {
    const item = run(
      candidate({ exclusions: ['hold_tax', 'payment_open', 'hold_tax'] }),
      '2027-02-01'
    )[0];
    expect(item.state).toBe('excluded');
    expect(item.exclusions).toEqual(['hold_tax', 'payment_open']);
  });

  it('a missing date is never over, and is named once it could be', () => {
    const open = candidate({
      clockOn: null,
      clockBasis: 'missing',
      missing: 'closure_missing',
      notBefore: '2026-01-10',
    });
    expect(run(open, '2027-01-10')).toEqual([]);
    expect(run(open, '2027-01-11')[0]).toMatchObject({
      state: 'excluded',
      keepUntil: null,
      exclusions: ['closure_missing'],
    });
    expect(
      run({ ...open, missing: undefined, notBefore: null }, '2027-01-11')[0]
    ).toMatchObject({ state: 'excluded', exclusions: ['date_missing'] });
  });

  it('an unknown sign-in counts from the first day of recording', () => {
    const account = candidate({
      class: 'account_uploads',
      clockOn: null,
      missing: 'sign_in_unknown',
      notBefore: '2020-01-01',
      fallback: { on: '2027-01-05', basis: 'recording_began' },
    });
    expect(run(account, '2028-01-05')[0]).toMatchObject({
      state: 'excluded',
      exclusions: ['sign_in_unknown'],
    });
    expect(run(account, '2028-01-06')[0]).toMatchObject({
      state: 'eligible',
      clockBasis: 'recording_began',
      clockOn: '2027-01-05',
    });
  });

  it('nothing without records, and nothing of the other rhythm', () => {
    expect(run(candidate({ records: [] }), '2030-01-01')).toEqual([]);
    expect(evaluate([candidate()], periods, 'annual', '2030-01-01')).toEqual(
      []
    );
  });

  it('checks an approved item again', () => {
    const [now] = run(candidate(), '2027-02-01');
    const approved = { key: now.key, records: now.records };
    expect(recheckItem(approved, now)).toEqual({ ok: true, reasons: [] });
    expect(recheckItem(approved, undefined).reasons).toEqual(['no_longer_due']);
    expect(
      recheckItem(approved, {
        ...now,
        state: 'excluded',
        exclusions: ['hold_dispute'],
      })
    ).toEqual({ ok: false, reasons: ['hold_dispute'] });
    expect(
      recheckItem(
        { ...approved, records: [{ table: 'shared.documents', ids: ['d2'] }] },
        now
      ).reasons
    ).toEqual(['records_changed']);
  });
});

describe('a record in two groups', () => {
  const file = [{ table: 'shared.documents', ids: ['d1'] }];
  const decision = candidate({
    class: 'contract_case',
    clockOn: '2015-06-01',
    records: file,
  });
  const letter = candidate({
    class: 'contract_correspondence',
    clockOn: '2015-06-01',
    records: file,
  });
  const listed = (all: Candidate[], asOf: string) =>
    (['quarterly', 'annual'] as const).flatMap((cadence) =>
      evaluate(all, periods, cadence, asOf).map((i) => [
        i.class,
        i.keepUntil,
        i.state,
      ])
    );

  it('the longest period wins, in any order', () => {
    for (const all of [
      [decision, letter],
      [letter, decision],
    ]) {
      expect(listed(all, '2019-02-01')).toEqual([]);
      expect(listed(all, '2021-12-31')).toEqual([]);
      expect(listed(all, '2022-01-01')).toEqual([
        ['contract_correspondence', '2021-12-31', 'eligible'],
      ]);
    }
  });

  it('also a group of the other rhythm', () => {
    const copy = candidate({ clockOn: '2015-06-01', records: file });
    expect(listed([copy, letter], '2019-02-01')).toEqual([]);
    expect(listed([copy], '2019-02-01')).toHaveLength(1);
  });

  it('a hold or a missing date on one group keeps the record', () => {
    const held = { ...decision, exclusions: ['hold_tax' as const] };
    expect(listed([letter, held], '2030-01-01')).toEqual([
      ['contract_case', '2018-12-31', 'excluded'],
    ]);
    const undated = { ...decision, clockOn: null };
    expect(listed([letter, undated], '2030-01-01')).toEqual([
      ['contract_case', null, 'excluded'],
    ]);
  });

  it('only the shared record is held back, and the check sees it', () => {
    const two = {
      ...decision,
      records: [{ table: 'shared.documents', ids: ['d1', 'd2'] }],
    };
    const [before] = evaluate([two], periods, 'annual', '2019-02-01');
    const [now] = evaluate([two, letter], periods, 'annual', '2019-02-01');
    expect(now.records).toEqual([{ table: 'shared.documents', ids: ['d2'] }]);
    expect(recheckItem(before, now).reasons).toEqual(['records_changed']);
  });

  it('a parent row stays as long as a record that hangs on it', () => {
    const claim = candidate({
      class: 'contract_correspondence',
      clockOn: '2015-06-01',
      records: [{ table: 'claims.claims', ids: ['c1'] }],
    });
    const money = candidate({
      class: 'accounting',
      clockOn: '2015-12-31',
      records: [{ table: 'claims.payout_releases', ids: ['r1'] }],
      needs: claim.records,
    });
    expect(listed([claim, money], '2022-01-01')).toEqual([]);
    expect(listed([claim, money], '2024-01-01')).toHaveLength(2);
  });
});

describe('when a recorded end counts', () => {
  const facts = (over: Partial<ClosureFacts> = {}): ClosureFacts => ({
    status: 'rejected',
    withdrawnOn: null,
    paymentOpen: false,
    lastPaid: null,
    ...over,
  });
  const check = (kind: string, over: Partial<ClosureFacts> = {}) =>
    closureProblem({ kind, closedOn: '2026-03-01' }, facts(over));

  it('never while the claim runs', () => {
    for (const status of ['draft', 'ready', 'submitted', 'processing', null])
      expect(check('incomplete', { status })).toBe('claim_running');
  });

  it('each kind needs what the claim shows', () => {
    expect(check('incomplete')).toBeNull();
    expect(check('rejection_final')).toBeNull();
    expect(check('discontinued')).toBeNull();
    expect(check('rejection_final', { paymentOpen: true })).toBe(
      'payment_open'
    );
    expect(check('refund_paid')).toBe('not_completed');
    expect(check('withdrawal')).toBe('needs_withdrawal');
    const withdrawnOn = '2026-02-01';
    expect(check('withdrawal', { withdrawnOn })).toBeNull();
    expect(check('withdrawal', { withdrawnOn, status: 'submitted' })).toBe(
      null
    );
    expect(check('withdrawal', { withdrawnOn: '2026-03-02' })).toBe(
      'before_withdrawal'
    );
    expect(check('rejection_final', { withdrawnOn })).toBe('is_withdrawal');
    const status = 'completed';
    expect(check('refund_paid', { status })).toBe('needs_payment');
    expect(check('refund_paid', { status, lastPaid: '2026-02-01' })).toBeNull();
    expect(check('incomplete', { status, lastPaid: '2026-02-01' })).toBe(
      'needs_payment'
    );
  });
});

describe('privacy requests', () => {
  const none = new Set<string>();

  it('the task is due on the last working day before the answer is', () => {
    expect(requestTaskDue('2027-02-05', '2027-01-05', none)).toBe('2027-02-05');
    // A Sunday.
    expect(requestTaskDue('2027-02-07', '2027-01-05', none)).toBe('2027-02-05');
    // New Year's Day, a Friday.
    expect(requestTaskDue('2027-01-01', '2026-12-01', none)).toBe('2026-12-31');
    // Christmas and a weekend; closed days from Settings count too.
    expect(
      requestTaskDue('2026-12-27', '2026-12-01', new Set(['2026-12-24']))
    ).toBe('2026-12-23');
  });

  it('a request recorded too late is due today', () => {
    expect(requestTaskDue('2027-01-05', '2027-02-08', none)).toBe('2027-02-08');
  });

  it('what completion still needs', () => {
    const empty = {
      kind: 'deletion',
      identityStatus: 'pending',
      actionTaken: null,
      exceptions: null,
      completionEvidence: null,
      responseText: null,
      responseSentOn: null,
      deletionAuthorisedAt: null,
    };
    expect(missingForCompletion(empty, 'fulfilled')).toHaveLength(5);
    const answered = {
      ...empty,
      responseText: 'Text',
      responseSentOn: '2027-01-05',
    };
    expect(missingForCompletion(answered, 'withdrawn')).toEqual([]);
    expect(missingForCompletion(answered, 'refused')).toEqual([
      'the reason for the exception or the refusal',
    ]);
    const done = {
      ...answered,
      identityStatus: 'confirmed',
      actionTaken: 'x',
      completionEvidence: 'y',
    };
    expect(missingForCompletion(done, 'fulfilled')).toEqual([
      'a manager’s authorisation of the deletion',
    ]);
    expect(
      missingForCompletion({ ...done, kind: 'access' }, 'fulfilled')
    ).toEqual([]);
  });
});

/**
 * On purpose: this wave must not be able to delete, mask or change client
 * data. Part (b) will add that in a file of its own and change this test.
 */
describe('the privacy code writes its own tables only', () => {
  const root = join(__dirname, '..');
  const files = [
    ...readdirSync(join(root, 'services/privacy')).map(
      (f) => `services/privacy/${f}`
    ),
    'routes/privacy-admin.ts',
    'routes/privacy-answer.ts',
    'routes/retention-delete-admin.ts',
    'routes/test-data-admin.ts',
    'retention-cron.handler.ts',
  ].filter((f) => !f.endsWith('.test.ts'));
  /**
   * Part (b): the only files that may delete client data. All of them stop
   * when the global switch is off (services/privacy/retention-delete.db.
   * test.ts); no other file may call them, see below.
   */
  const DELETE = [
    'services/privacy/erase.ts',
    'services/privacy/retention-delete.ts',
    'services/privacy/test-data.ts',
  ];
  const OWN = [
    'accountSignIns',
    'auditLogs', // insert only, see below
    'privacyPeriods',
    'privacyRequestEvents',
    'privacyRequests',
    'retentionBatchItems',
    'retentionBatches',
    'retentionClosures',
    'retentionDeletions',
    'retentionFiles',
    'retentionGivenUp',
    'retentionHolds',
    'retentionNotices',
    'retentionSettings',
    'staffTasks',
  ];
  const source = (f: string) => readFileSync(join(root, f), 'utf8');

  it.each(files)('%s', (file) => {
    const code = source(file);
    // Works on tables named by the catalog, see its header.
    const writes = file.endsWith('/erase.ts')
      ? []
      : [
          ...code.matchAll(
            /(?<!Service|createHash\('sha256'\)\s*)\.(insert|update|delete)\(\s*(\w*)/g
          ),
        ];
    for (const [, verb, table] of writes) {
      expect(verb, table).not.toBe('delete');
      expect(OWN).toContain(table);
      if (table === 'auditLogs') expect(verb).toBe('insert');
    }
    // No way around the query builder, to storage or to a mail.
    if (!DELETE.includes(file)) expect(code).not.toMatch(/\.execute\(/);
    expect(code).not.toMatch(/DeleteObject|S3Service|sendEmail/);
    expect(code).not.toMatch(/services\/email|client-s3|client-ses/);
  });

  it('only the checked ways lead to a deletion', () => {
    const all = (readdirSync(root, { recursive: true }) as string[]).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.test.ts')
    );
    const users = (module: RegExp) =>
      all.filter((f) => module.test(source(f))).sort();
    expect(users(/\bplanErase\(|\berase\(/)).toEqual(DELETE);
    expect(users(/\beraseStoredFile\(/)).toEqual([
      'services/privacy/erase-files.ts',
      'utils/s3-erase.ts',
    ]);
    expect(users(/\bdeleteItem\(|\beraseWaitingFiles\(/)).toEqual([
      'services/privacy/erase-files.ts',
      'services/privacy/retention-delete.ts',
      'services/privacy/test-data.ts',
    ]);
    // By a manager's request only, never by a job.
    expect(users(/\bTestDataService\b/)).toEqual([
      'routes/test-data-admin.ts',
      'services/privacy/test-data.ts',
    ]);
    expect(users(/\bRetentionDeleteService\.run\(/)).toEqual([
      'routes/retention-delete-admin.ts',
    ]);
  });

  it('test data: no outside service is contacted', () => {
    expect(source('services/privacy/test-data.ts')).not.toMatch(
      /lexoffice|lexware['/]|lettershop|stripe['/]|client-mails|fetch\(/i
    );
  });

  it('only the notices before a deletion may send an e-mail', () => {
    expect(files.filter((f) => /gpr-mail'/.test(source(f)))).toEqual([
      'services/privacy/deletion-notices.ts',
    ]);
  });

  it('the rules are read without any way to write', () => {
    const code = source('services/privacy/retention-candidates.ts');
    expect(code).not.toMatch(/\.(insert|update|delete|transaction)\(/);
    expect(source('services/privacy/retention.ts')).toContain(
      "accessMode: 'read only'"
    );
  });
});
