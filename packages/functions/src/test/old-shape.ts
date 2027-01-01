/**
 * A small database as production has it before the update: only the
 * migrations up to `OLD_END`, and made-up records that are under way. The
 * test then runs the other migrations and the daily jobs on it
 * (services/move-check/old-shape.db.test.ts).
 *
 * It is a database of its own next to the one the other tests use, and is
 * dropped at the end.
 */
import { randomBytes, randomUUID } from 'crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

/** The last migration production has (`main`, 29 Dec 2026). */
export const OLD_END = 62;
const MIGRATIONS = join(__dirname, '../drizzle/migrations');

type Row = Record<string, unknown>;
export type OldSql = ReturnType<typeof postgres>;

const DAY = 86_400_000;
/** Days from now; negative: ago. */
export const at = (days: number): Date => new Date(Date.now() + days * DAY);
export const day = (days: number): string =>
  at(days).toISOString().slice(0, 10);

export interface OldShape {
  url: string;
  sql: OldSql;
  /** The migrations after `OLD_END`, as a deploy runs them. */
  update(): Promise<void>;
  drop(): Promise<void>;
}

/** On a connection of its own: drizzle changes how one writes dates. */
async function migrateFrom(url: string, migrationsFolder: string) {
  const client = postgres(url, { max: 1, onnotice: () => {} });
  await migrate(drizzle(client), { migrationsFolder });
  await client.end();
}

export async function oldShapeDatabase(baseUrl: string): Promise<OldShape> {
  const name = `old_shape_${randomBytes(4).toString('hex')}`;
  const base = postgres(baseUrl, { max: 1, onnotice: () => {} });
  await base.unsafe(`create database ${name}`);
  await base.end();
  const url = baseUrl.replace(/\/[^/?]+(\?|$)/, `/${name}$1`);
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  for (const schema of ['shared', 'gpr', 'claims', 'vbl'])
    await sql.unsafe(`create schema if not exists ${schema}`);

  const old = mkdtempSync(join(tmpdir(), 'old-shape-'));
  try {
    cpSync(MIGRATIONS, old, { recursive: true });
    const path = join(old, 'meta/_journal.json');
    const journal = JSON.parse(readFileSync(path, 'utf8'));
    journal.entries = journal.entries.filter(
      (e: { idx: number }) => e.idx <= OLD_END
    );
    writeFileSync(path, JSON.stringify(journal));
    await migrateFrom(url, old);
  } finally {
    rmSync(old, { recursive: true, force: true });
  }
  return {
    url,
    sql,
    update: () => migrateFrom(url, MIGRATIONS),
    async drop() {
      await sql.end();
      const admin = postgres(baseUrl, { max: 1, onnotice: () => {} });
      await admin.unsafe(`drop database if exists ${name} with (force)`);
      await admin.end();
    },
  };
}

const isJson = (v: unknown) =>
  !!v && typeof v === 'object' && !(v instanceof Date);

async function insert(sql: OldSql, table: string, row: Row): Promise<string> {
  const values = { id: randomUUID(), ...row };
  const [schema, name] = table.split('.');
  await sql`insert into ${sql(schema)}.${sql(name)} ${sql(
    Object.fromEntries(
      Object.entries(values).map(([k, v]) => [
        k,
        isJson(v) ? sql.json(v as never) : v,
      ])
    ) as never
  )}`;
  return values.id as string;
}

const CLIENT = {
  first_name: 'Juan',
  last_name: 'Specimen',
  date_of_birth: '1985-11-03',
  gender: 'male',
  place_of_birth: 'Sample City',
  nationality: 'PHL',
  passport_number: 'P0000000A',
  passport_issue_date: '2020-01-01',
  passport_expiry_date: '2030-01-01',
  current_address_line1: '1 Specimen Street',
  current_city: 'Sample City',
  current_country: 'PH',
  german_street: 'Musterstraße 1',
  german_city: 'Berlin',
  move_out_date: '2023-07-15',
  german_contribution_months: 38,
  vsnr: '65031185S003',
  case_type: 'drv_refund',
  claim_type: 'own_refund',
  handling_route: 'law_firm',
  communication_owner: 'Case Owner',
  communication_owner_email: 'owner@example.com',
  account_holder_name: 'Juan Specimen',
};

const STEPS = [
  'claimType',
  'passportUpload',
  'currentAddress',
  'lastAddressInGermany',
  'bankDetails',
  'signDocuments',
  'identityConfirmationForm',
  'reviewInformation',
  'finalConfirmation',
];

const done = (steps: string[]) =>
  Object.fromEntries(steps.map((step) => [step, true]));

/** Everything by name, so that a test can say which record it means. */
export async function seedInFlight(sql: OldSql) {
  const ids: Record<string, string> = {};
  const clients: string[] = [];
  let n = 0;

  ids.staff = await insert(sql, 'shared.users', {
    email: 'staff@example.com',
    email_verified: true,
    role: 'admin',
  });
  ids.firm = await insert(sql, 'shared.law_firms', {
    name: 'Sample Law Firm',
    contact_email: 'firm@example.com',
    notification_email: 'firm-notices@example.com',
  });
  ids.firmUser = await insert(sql, 'shared.users', {
    email: 'member@firm.example.com',
    email_verified: true,
    role: 'law_firm',
  });
  await insert(sql, 'shared.law_firm_members', {
    law_firm_id: ids.firm,
    user_id: ids.firmUser,
  });

  async function document(userId: string, type: string): Promise<string> {
    return insert(sql, 'shared.documents', {
      user_id: userId,
      file_name: `${type}.pdf`,
      file_type: 'application/pdf',
      file_size: 10,
      s3_key: `documents/${userId}/${type}-${randomUUID()}.pdf`,
      document_type: type,
      status: 'completed',
    });
  }

  /** A client with one claim; `signed`: with signature, passport, A1002. */
  async function claim(
    name: string,
    row: Row = {},
    opts: { signed?: boolean } = {}
  ): Promise<string> {
    const email = `client-${++n}@example.com`;
    clients.push(email);
    const userId = await insert(sql, 'shared.users', {
      email,
      email_verified: true,
      role: 'user',
      created_at: at(-90),
    });
    ids[`${name}:user`] = userId;
    const signature =
      opts.signed === false
        ? null
        : await insert(sql, 'shared.signatures', {
            user_id: userId,
            signature_data: 'data:image/png;base64,iVBORw0KGgo=',
            created_at: at(-80),
          });
    const id = await insert(sql, 'claims.claims', {
      ...CLIENT,
      user_id: userId,
      status: 'submitted',
      workflow_state: 'submitted',
      completed_steps: done(STEPS),
      signature_id: signature,
      signature_completed_at: signature ? at(-80) : null,
      submitted_at: at(-80),
      created_at: at(-90),
      updated_at: at(-30),
      terms_version: '2026-12-17',
      terms_accepted_at: at(-80),
      ...row,
    });
    ids[name] = id;
    if (signature)
      for (const role of ['passport', 'certified_id_form'])
        await insert(sql, 'claims.claim_documents', {
          claim_id: id,
          document_id: await document(userId, role),
          document_role: role,
          created_at: at(-80),
        });
    return id;
  }

  const released: Row = {
    law_firm_id: ids.firm,
    law_firm_assigned_at: at(-40),
    law_firm_released_at: at(-40),
    law_firm_case_state: 'assigned',
    review_status: 'approved',
    review_status_at: at(-40),
    status: 'processing',
    workflow_state: 'processing',
  };
  const posted = (days: number): Row => ({
    ...released,
    law_firm_released_at: at(-days - 5),
    law_firm_downloaded_at: at(-days - 3),
    law_firm_submitted_at: at(-days),
    law_firm_case_state: 'submitted',
    law_firm_ref: `26/${100 + n}`,
    submission_date: day(-days),
    pension_office: 'Sample Pension Office',
    drv_office: 'Sample Pension Office',
    next_client_update_due: day(1),
    last_client_update_sent: day(-25),
  });
  const pack = (days: number): Row => ({
    submission_pack_s3_key: `packs/${randomUUID()}.pdf`,
    submission_pack_generated_at: at(-days),
    // Before the update a manifest named no content.
    submission_pack_manifest: { documents: ['V0901', 'A1310'] },
  });

  // ----------------------------------------- 1. open client-update drafts
  async function draft(claimId: string, row: Row = {}): Promise<string> {
    return insert(sql, 'claims.client_update_tasks', {
      claim_id: claimId,
      kind: 'client_update_draft',
      template_key: 'M3_ONWARD',
      trigger: 'scheduled',
      assigned_to: 'Case Owner',
      assigned_to_email: 'owner@example.com',
      due_date: day(1),
      draft_subject: 'Your refund application: an update',
      draft_body:
        'Hi Juan,\n\nWe are still waiting for the decision.\n\nBest regards',
      unresolved_placeholders: [],
      variables: { firstName: 'Juan' },
      status: 'open',
      created_at: at(-1),
      updated_at: at(-1),
      notified_at: at(-1),
      ...row,
    });
  }
  ids.draftUntouched = await draft(
    await claim('updateUntouched', posted(95)),
    {}
  );
  ids.draftEdited = await draft(await claim('updateEdited', posted(96)), {
    draft_body:
      'Hi Juan,\n\nI phoned the office for you this morning and they are still waiting for the decision.\n\nBest regards',
  });
  await insert(sql, 'shared.audit_logs', {
    user_id: ids.staff,
    action: 'client_updates_draft_edited',
    resource: 'claim',
    resource_id: ids.updateEdited,
    details: { taskId: ids.draftEdited },
    created_at: at(-1),
  });

  // ------------------------------------------- 2. open requests, uploads
  const task = (over: Row = {}) => ({
    id: randomUUID(),
    text: 'Please send the page with the stamp again.',
    dueDate: day(10),
    button: 'Upload requested documents',
    contactLogId: null,
    createdAt: at(-5).toISOString(),
    ...over,
  });
  await claim('requestOpen', {
    review_status: 'changes_requested',
    review_status_at: at(-5),
    review_note: 'Please send the page with the stamp again.',
    open_customer_task: task({
      source: 'review',
      documentRole: 'certified_id_form',
    }),
  });
  const received = task({ documentsReceivedAt: at(-2).toISOString() });
  await claim('requestReceived', {
    review_status: 'pending',
    review_status_at: at(-2),
    open_customer_task: received,
  });
  ids.receivedFile = await document(ids['requestReceived:user'], 'other');
  await insert(sql, 'claims.client_task_documents', {
    claim_id: ids.requestReceived,
    customer_task_id: received.id,
    document_id: ids.receivedFile,
    created_at: at(-2),
  });
  await claim('requestUnreadable', {
    ...posted(97),
    next_client_update_due: day(20),
    open_customer_task: task({ id: 'task-1', dueDate: 'next week' }),
  });
  await claim('waitsForCheck', {
    review_status: 'pending',
    review_status_at: at(-3),
  });

  // ------------------------------------------------- 3. the old intake
  await claim(
    'intakeStarted',
    {
      status: 'draft',
      workflow_state: 'documents',
      completed_steps: done(STEPS.slice(0, 3)),
      submitted_at: null,
      terms_version: null,
      terms_accepted_at: null,
      updated_at: at(-20),
    },
    { signed: false }
  );
  await claim('intakeSigned', {
    status: 'draft',
    workflow_state: 'id_verification',
    completed_steps: done(STEPS.slice(0, 6)),
    submitted_at: null,
    terms_version: null,
    terms_accepted_at: null,
    updated_at: at(-20),
  });

  // ---------------------------------- 4. with the firm, not posted yet
  for (const i of [1, 2, 3])
    await claim(`downloaded${i}`, {
      ...released,
      ...pack(38),
      law_firm_downloaded_at: at(-38),
      law_firm_overdue_warned_at: at(-30),
    });
  for (const i of [1, 2, 3]) await claim(`released${i}`, { ...released });
  await claim('approvedForLater', {
    review_status: 'approved',
    review_status_at: at(-10),
    file_from: day(40),
    file_from_confirm_sent_at: at(-10),
  });
  for (const i of [1, 2, 3])
    await claim(`approvedNow${i}`, {
      review_status: 'approved',
      review_status_at: at(-1),
      file_from: day(0),
      file_from_confirm_sent_at: at(-10),
    });
  const turkiye: Row = { nationality: 'TUR', current_country: 'TR' };
  for (const i of [1, 2]) {
    await claim(`turkiyeReleased${i}`, { ...released, ...turkiye });
    await claim(`turkiyeWaiting${i}`, {
      ...turkiye,
      review_status: 'pending',
      review_status_at: at(-3),
    });
  }
  await claim('turkiyeDownloaded', {
    ...released,
    ...turkiye,
    ...pack(38),
    law_firm_downloaded_at: at(-38),
    law_firm_overdue_warned_at: at(-30),
  });
  await claim('australia', { ...released, current_country: 'AU' });

  // ------------------------------------------------------- 5. payouts
  const decision = (claimId: string, row: Row = {}) =>
    insert(sql, 'claims.payout_decisions', {
      claim_id: claimId,
      received_at: day(-30),
      atlaes_received_at: day(-30),
      client_review_by: day(-1),
      decision_date: day(-35),
      refund_amount_eur: '5000.00',
      notified_kind: 'E1',
      notified_at: at(-30),
      published_at: at(-30),
      published_by: ids.staff,
      source: 'admin',
      objection_deadline: day(60),
      review_outcome: 'confirmed',
      reviewed_at: at(-20),
      created_at: at(-30),
      ...row,
    });
  const refund = (over: Row = {}): Row => ({
    ...posted(200),
    decision_received_at: at(-30),
    client_update_stopped_at: at(-20),
    client_update_stop_reason: 'payout',
    next_client_update_due: null,
    senior_review_task_created_at: at(-15),
    funds_received_at: at(-20),
    ...over,
  });
  async function payout(
    name: string,
    row: Row = {},
    claimRow: Row = {},
    invoiced = true,
    decisionRow: Row = {}
  ) {
    const claimId = await claim(name, refund(claimRow));
    const decisionId = await decision(claimId, decisionRow);
    const releaseId = await insert(sql, 'claims.payout_releases', {
      claim_id: claimId,
      decision_id: decisionId,
      amount_received_eur: '5000.00',
      value_date: day(-20),
      funds_recorded_at: at(-20),
      fee_eur: '487.50',
      law_firm_fee_eur: '178.50',
      atlaes_share_eur: '309.00',
      client_amount_eur: '4512.50',
      invoice_number: invoiced ? `RE-${1000 + n}` : null,
      matched_at: at(-20),
      matched_by: 'auto',
      status: 'open',
      created_at: at(-20),
      updated_at: at(-20),
      ...row,
    });
    const receiptId = await insert(sql, 'claims.funds_receipts', {
      claim_id: claimId,
      amount_received: '5000.00',
      value_date: day(-20),
      fee: '487.50',
      law_firm_fee: '178.50',
      atlaes_share: '309.00',
      client_amount: '4512.50',
      fee_config: {},
      decision_amount: '5000.00',
      payout_release_id: releaseId,
      created_at: at(-20),
    });
    if (invoiced)
      await insert(sql, 'claims.invoices', {
        claim_id: claimId,
        funds_receipt_id: receiptId,
        kind: 'invoice',
        provider: 'lexware',
        provider_id: randomUUID(),
        invoice_number: `RE-${1000 + n}`,
        status: 'issued',
        gross_amount: '309.00',
        tax_rate_percent: '19.00',
        voucher_date: day(-19),
        issued_at: at(-19),
        created_at: at(-19),
      });
    ids[`${name}:release`] = releaseId;
    return { claimId, releaseId, receiptId, decisionId };
  }
  const mailed = async (
    { claimId, releaseId }: { claimId: string; releaseId: string },
    template: string,
    key: string,
    days: number
  ) => {
    await insert(sql, 'claims.payout_email_log', {
      claim_id: claimId,
      release_id: releaseId,
      template,
      event_key: key,
      template_version: '1',
      recipient: 'client@example.com',
      status: 'sent',
      sent_at: at(-days),
      created_at: at(-days),
    });
  };
  const transfers = async (
    p: { claimId: string; releaseId: string; receiptId: string },
    row: Row
  ) => {
    for (const [kind, recipient, amount] of [
      ['client', 'SummitFX GmbH', '4512.50'],
      ['atlaes', 'ATLAES GmbH', '309.00'],
    ])
      await insert(sql, 'claims.payout_lines', {
        claim_id: p.claimId,
        payout_release_id: p.releaseId,
        funds_receipt_id: p.receiptId,
        law_firm_id: ids.firm,
        kind,
        route: kind === 'client' ? 'B' : null,
        recipient,
        amount,
        // Never a real account in a test.
        account: 'DE00 0000 0000 0000 0000 00',
        bank: 'Sample Bank',
        transfer_method: 'SEPA',
        reference: 'ZE-2026-0001',
        created_at: at(-2),
        ...row,
      });
  };
  // Invited 4 days ago: the old reminders come after 7, 14 and 30 days,
  // the new ones after 3.
  const invited = await payout('payoutInvited', {
    invited_at: at(-4),
    notified_kind: 'E1R',
    notified_at: at(-4),
  });
  await mailed(invited, 'E1R', `E1:${invited.releaseId}`, 4);

  const account = {
    accountHolder: 'Juan Specimen',
    iban: null,
    accountNumber: '000123456',
    bic: 'TESTPHMM',
    bank: 'Sample Bank',
    country: 'PH',
    currency: 'PHP',
  };
  const signed = await payout('payoutSigned', {
    status: 'signed',
    invited_at: at(-10),
    notified_kind: 'E1R',
    notified_at: at(-10),
    signed_at: at(-2),
    signer_ip: '203.0.113.7',
    account,
    account_confirmed_at: at(-2),
    route: 'B',
    ze_document_number: 'ZE-2026-0001',
    audit_record: { signer: 'Juan Specimen', acceptedAt: at(-2) },
    priority_requested_at: null,
  });
  await mailed(signed, 'E1R', `E1:${signed.releaseId}`, 10);
  await mailed(signed, 'E3R', `E3:${signed.releaseId}`, 2);
  await transfers(signed, { planned_on: day(2) });

  // The invoice failed at the time; nobody has made it since.
  for (const i of [1, 2]) await payout(`payoutNoInvoice${i}`, {}, {}, false);

  // Ready, but signing was paused or an account was missing at the time.
  await payout('payoutNeverInvited');
  const reminder = await payout('payoutReminderDue', {
    invited_at: at(-8),
    notified_kind: 'E1R',
    notified_at: at(-8),
  });
  await mailed(reminder, 'E1R', `E1:${reminder.releaseId}`, 8);
  const review = await payout(
    'payoutReviewDue',
    { invited_at: at(-5), notified_kind: 'E1R', notified_at: at(-5) },
    {},
    true,
    { client_review_by: day(2), review_outcome: null, reviewed_at: null }
  );
  await mailed(review, 'E1R', `E1:${review.releaseId}`, 5);
  await mailed(review, 'mark', `RI:${review.decisionId}`, 5);
  await payout('payoutRejected', {}, { status: 'rejected' });
  const thanks = await payout('payoutThanksDue', {
    status: 'signed',
    invited_at: at(-20),
    notified_kind: 'E1R',
    notified_at: at(-20),
    signed_at: at(-18),
    account,
    route: 'B',
    onward_amount: '290000.00',
    onward_currency: 'PHP',
    onward_transfer_date: day(-6),
    onward_recorded_at: at(-6),
    receipt_status: 'confirmed',
    receipt_status_at: at(-1),
  });
  await transfers(thanks, {
    status: 'paid',
    paid_on: day(-8),
    paid_by: ids.firmUser,
    paid_at: at(-8),
  });
  for (const [template, days] of [
    ['E1', 20],
    ['E3', 18],
    ['E4', 6],
  ] as const)
    await mailed(
      thanks,
      `${template}R`,
      `${template}:${thanks.releaseId}`,
      days
    );

  // Shown as matched, but the money was never booked (migration 0063).
  const statement = await insert(sql, 'claims.statement_imports', {
    law_firm_id: ids.firm,
    file_name: 'statement.csv',
    file_kind: 'csv',
    column_map: {},
    created_at: at(-12),
  });
  ids.lostLine = await insert(sql, 'claims.statement_lines', {
    import_id: statement,
    law_firm_id: ids.firm,
    line_no: 1,
    amount: '5000.00',
    value_date: day(-12),
    reference: 'Sample reference',
    status: 'matched',
    claim_id: ids.payoutInvited,
    dedupe_hash: 'old-line',
    created_at: at(-12),
  });
  for (const [name, type] of [
    ['companyPension', 'bav_cashout'],
    ['publicSector', 'vbl_refund'],
  ])
    await claim(name, {
      case_type: type,
      pension_type: type === 'bav_cashout' ? 'private' : 'public',
    });

  for (const i of [1, 2])
    await decision(
      await claim(
        `decisionUnpublished${i}`,
        refund({
          funds_received_at: null,
          client_update_stopped_at: null,
          client_update_stop_reason: null,
          next_client_update_due: day(10),
        })
      ),
      {
        review_outcome: null,
        reviewed_at: null,
        published_at: null,
        published_by: null,
        notified_kind: null,
        notified_at: null,
        created_at: at(-12),
        received_at: day(-12),
      }
    );
  const paid = await payout(
    'payoutArrived',
    {
      status: 'signed',
      invited_at: at(-40),
      notified_kind: 'E1R',
      notified_at: at(-40),
      signed_at: at(-35),
      account,
      route: 'B',
      onward_amount: '290000.00',
      onward_currency: 'PHP',
      onward_transfer_date: day(-25),
      onward_recorded_at: at(-25),
      expected_arrival_date: day(-20),
      receipt_status: 'confirmed',
      receipt_status_at: at(-18),
    },
    {
      status: 'completed',
      workflow_state: 'completed',
      paid_out_at: at(-25),
      law_firm_closed_at: at(-18),
    }
  );
  await transfers(paid, {
    status: 'paid',
    paid_on: day(-27),
    paid_by: ids.firmUser,
    paid_at: at(-27),
  });
  for (const [template, days] of [
    ['E1', 40],
    ['E3', 35],
    ['E4', 25],
    ['E5', 18],
  ] as const)
    await mailed(paid, `${template}R`, `${template}:${paid.releaseId}`, days);
  await mailed(paid, 'E5', `REVIEWINV:${paid.claimId}`, 18);

  // ---------------------------------------------------- 6. saved settings
  for (const [key, value] of [
    ['payout_signing', { paused: false }],
    ['summitfx_stall', { workingDays: 3 }],
    // Not accepted any more: the platform works with the default instead.
    ['working_calendar', { closures: 'see the wall' }],
    ['old_feature_switch', { on: true }],
  ] as const)
    await sql`insert into shared.ops_settings (key, value, updated_by, updated_at) values (${key}, ${sql.json(value as never)}, ${ids.staff}, ${at(-30)})`;

  // -------------------------------------------- 7. what daily jobs read
  for (const [type, over] of [
    ['gpr-elig-review', {}],
    ['gpr-elig-signup', { result: 'PROCEED' }],
  ] as const)
    await insert(sql, 'gpr.leads', {
      type,
      email: `lead-${type}@example.com`,
      created_at: at(-15),
      updated_at: at(-15),
      ...over,
    });
  await insert(sql, 'claims.client_letters', {
    claim_id: ids.updateEdited,
    document_id: await document(ids['updateEdited:user'], 'client_letter'),
    created_at: at(-6),
  });
  const letterDoc = await document(ids.staff, 'drv_letter');
  ids.letter = await insert(sql, 'claims.law_firm_letters', {
    law_firm_id: ids.firm,
    uploaded_by: ids.firmUser,
    document_id: letterDoc,
    file_name: 'letter.pdf',
    file_type: 'application/pdf',
    file_size: 10,
    file_sha256: randomBytes(32).toString('hex'),
    s3_key: 'letters/letter.pdf',
    status: 'matched',
    ocr_status: 'done',
    ocr_text: 'Anforderung von Unterlagen',
    extracted: { vsnr: [], az: [], name: null, letterDate: day(-9) },
    letter_type: 'document_request',
    match_method: 'admin',
    match_reason: 'az',
    claim_id: ids.requestUnreadable,
    next_step_status: 'pending',
    next_step_action: 'notify_client',
    created_at: at(-9),
  });
  return {
    ids,
    clients,
    firmEmails: [
      'firm@example.com',
      'firm-notices@example.com',
      'member@firm.example.com',
    ],
  };
}
