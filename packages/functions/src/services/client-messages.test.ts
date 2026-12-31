import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  env: {
    OPS_NOTIFICATION_EMAIL: 'ops@example.com, second@example.com' as
      | string
      | undefined,
    MAIL_BRAND: undefined as 'gpr' | 'companypension' | undefined,
    // Read on import by the leads config, which the intake checks bring in.
    LEADS_SITE_URL: 'https://example.com',
  },
  claimRows: [] as unknown[],
  sendResult: true,
  sendEmail: vi.fn(),
  inserts: [] as { table: unknown; values: unknown }[],
}));

// The database here is a stand-in; takeover.db.test.ts has the real one.
vi.mock('./client-updates/takeover', () => ({
  personalSigner: async () => null,
  takeoverProblem: async () => ({ signer: null, problem: null }),
  signatureOf: () => '',
}));
vi.mock('../utils/env', () => ({ env: mocks.env }));
vi.mock('../utils/logger', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {} },
}));
vi.mock('./ops-settings', () => ({
  OpsSettingsService: {
    payoutSigner: async () => ({
      senderName: 'Germany Pension Refund',
      teamName: 'Germany Pension Refund Team',
      caseTeamName: 'Your Case Management Team',
    }),
  },
}));
vi.mock('./email', () => ({
  sendClientMessageEmail: (...args: unknown[]) => {
    mocks.sendEmail(...args);
    return Promise.resolve(mocks.sendResult);
  },
}));
vi.mock('../utils/db', () => {
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    leftJoin: () => chain,
    where: () => chain,
    limit: async () => mocks.claimRows,
  };
  // Nothing was sent before; office-calls-follow-up.db.test.ts has the rest.
  const none = {
    from: () => none,
    where: () => none,
    orderBy: () => none,
    limit: async () => [],
  };
  const insert = (table: unknown) => ({
    values: async (values: unknown) => {
      mocks.inserts.push({ table, values });
    },
  });
  return {
    db: {
      select: () => chain,
      transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({ insert, select: () => none, execute: async () => [] }),
    },
  };
});

import {
  ClientMessagesService,
  unresolvedPlaceholders,
} from './client-messages';
import { claimWorkflowStates } from '../drizzle/schema/claims';
import { auditLogs } from '../drizzle/schema/shared';

const CLAIM = 'c0000000-0000-4000-8000-000000000001';
const actor = { id: 'admin-1', email: 'johannes@atlaes.de' };

function claim(over: Record<string, unknown> = {}) {
  return {
    id: CLAIM,
    userId: 'user-1',
    workflowState: 'submitted',
    caseType: 'drv_refund',
    pensionType: null,
    applicationId: 'app-1',
    communicationOwnerEmail: null,
    email: 'client@example.com',
    ...over,
  };
}

beforeEach(() => {
  mocks.claimRows = [claim()];
  mocks.sendResult = true;
  mocks.sendEmail.mockReset();
  mocks.inserts = [];
  mocks.env.OPS_NOTIFICATION_EMAIL = 'ops@example.com, second@example.com';
  mocks.env.MAIL_BRAND = undefined;
});

describe('unresolvedPlaceholders', () => {
  it('lists each placeholder once', () => {
    expect(
      unresolvedPlaceholders('Dear {{firstName}}, {{ date }} {{firstName}}')
    ).toEqual(['firstName', 'date']);
    expect(unresolvedPlaceholders('Dear Ana, all done.')).toEqual([]);
  });
});

describe('ClientMessagesService.getContext', () => {
  it('GPR replies go to the refund mailbox, never a staff address or the ops list', async () => {
    mocks.claimRows = [claim({ communicationOwnerEmail: 'anna@example.com' })];
    expect((await ClientMessagesService.getContext(CLAIM))?.replyTo).toBe(
      'refund@germanypensionrefund.com'
    );

    // OPS_NOTIFICATION_EMAIL is set (beforeEach) but is internal only.
    mocks.claimRows = [claim()];
    expect((await ClientMessagesService.getContext(CLAIM))?.replyTo).toBe(
      'refund@germanypensionrefund.com'
    );
  });

  it('uses the claim brand: DRV refunds are GPR, bAV is CompanyPension', async () => {
    const gpr = await ClientMessagesService.getContext(CLAIM);
    expect(gpr).toMatchObject({
      to: 'client@example.com',
      brand: 'gpr',
      fromName: 'Germany Pension Refund',
      signature: 'Your Case Management Team',
    });

    mocks.claimRows = [claim({ caseType: 'bav_cashout', applicationId: null })];
    mocks.env.OPS_NOTIFICATION_EMAIL = undefined;
    expect(await ClientMessagesService.getContext(CLAIM)).toMatchObject({
      brand: 'companypension',
      replyTo: 'support@companypension.de',
      signature: 'Your CompanyPension team',
    });
  });

  it('returns null for an unknown claim', async () => {
    mocks.claimRows = [];
    expect(await ClientMessagesService.getContext(CLAIM)).toBeNull();
  });
});

describe('ClientMessagesService.send', () => {
  it('sends the text as typed and records it on the timeline and audit log', async () => {
    const result = await ClientMessagesService.send(CLAIM, actor, {
      subject: '  Your documents  ',
      body: 'Dear Ana,\r\n\r\nWe received your payslip.\r\n\r\nKind regards,\r\nJohannes\n',
    });

    expect(result).toMatchObject({
      sent: true,
      to: 'client@example.com',
      replyTo: 'refund@germanypensionrefund.com',
    });
    expect(mocks.sendEmail).toHaveBeenCalledWith('client@example.com', {
      subject: 'Your documents',
      body: 'Dear Ana,\n\nWe received your payslip.\n\nKind regards,\nJohannes',
      brand: 'gpr',
      replyTo: 'refund@germanypensionrefund.com',
      signer: null,
    });

    const timeline = mocks.inserts.find((i) => i.table === claimWorkflowStates);
    expect(timeline?.values).toMatchObject({
      claimId: CLAIM,
      state: 'submitted',
      previousState: 'submitted',
      triggeredBy: 'admin',
      metadata: {
        type: 'client_message',
        subject: 'Your documents',
        to: 'client@example.com',
        adminEmail: 'johannes@atlaes.de',
      },
    });
    const audit = mocks.inserts.find((i) => i.table === auditLogs);
    expect(audit?.values).toMatchObject({
      userId: 'admin-1',
      action: 'client_message_sent',
      resourceId: CLAIM,
    });
  });

  it('another service: dates in the text need no answer, and nothing is promised', async () => {
    mocks.claimRows = [claim({ caseType: 'bav_cashout', applicationId: null })];
    const message = {
      subject: 'Hello',
      body: "You'll hear from us by 11 January 2099.",
    };
    expect(
      await ClientMessagesService.send(CLAIM, actor, message)
    ).toMatchObject({ sent: true });
    expect(
      await ClientMessagesService.send(CLAIM, actor, {
        ...message,
        promisedUpdateDate: '2099-01-11',
      })
    ).toMatchObject({ sent: false });
  });

  it('refuses empty text and leftover placeholders without sending', async () => {
    const result = await ClientMessagesService.send(CLAIM, actor, {
      subject: ' ',
      body: 'Dear {{firstName}},',
    });
    expect(result.sent).toBe(false);
    expect(!result.sent && result.problems).toEqual([
      'The subject is empty',
      'Replace the placeholder {{firstName}} before sending',
    ]);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.inserts).toEqual([]);
  });

  it('refuses a client without an e-mail address', async () => {
    mocks.claimRows = [claim({ email: null })];
    const result = await ClientMessagesService.send(CLAIM, actor, {
      subject: 'Hello',
      body: 'Text',
    });
    expect(!result.sent && result.problems).toEqual([
      'The client has no e-mail address',
    ]);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('records nothing when the e-mail fails', async () => {
    mocks.sendResult = false;
    const result = await ClientMessagesService.send(CLAIM, actor, {
      subject: 'Hello',
      body: 'Text',
    });
    expect(!result.sent && result.problems).toEqual([
      'The e-mail could not be sent; nothing was recorded',
    ]);
    expect(mocks.inserts).toEqual([]);
  });

  it('throws for an unknown claim', async () => {
    mocks.claimRows = [];
    await expect(
      ClientMessagesService.send(CLAIM, actor, { subject: 'a', body: 'b' })
    ).rejects.toThrow('Claim not found');
  });
});
