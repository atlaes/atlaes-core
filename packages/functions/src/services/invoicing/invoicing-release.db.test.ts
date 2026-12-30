/**
 * Admin "Create invoice in Lexware" on a release: the number always comes
 * from Lexware. Refused while Lexware is not connected; re-runs a pending
 * invoice; replaces a number that was typed in by hand on an open release;
 * never creates a second invoice for the same receipt.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { invoiceContacts, invoices } from '../../drizzle/schema/payout-queue';
import { clearPayoutAccountCache } from '../payout-accounts';
import { FundsService } from '../payout-queue/funds';
import { PayoutFlowService } from '../payout-flow';
import { PayoutEscrowService } from '../payout-flow/escrow';
import { DEFAULT_LAW_FIRM_ID } from '../law-firm';
import { publishedDecision } from '../../test/payout';
import {
  InvoicingError,
  InvoicingService,
  setInvoiceProviderForTests,
  type InvoiceProvider,
} from '.';
import { NoopInvoiceProvider } from './noop';

const tag = Math.random().toString(36).slice(2, 8).toUpperCase();
let seq = 700;
let lexwareCalls = 0;

const notConnected: InvoiceProvider = {
  name: 'none',
  async createInvoice() {
    return {
      status: 'pending',
      providerId: null,
      invoiceNumber: null,
      error: 'No invoice provider configured (LEXOFFICE_API_KEY unset)',
    };
  },
  async readInvoice() {
    throw new Error('not used');
  },
  async createCancellation() {
    throw new Error('not used');
  },
  async markPaid() {
    return { synced: false };
  },
};

const lexware: InvoiceProvider = {
  name: 'lexoffice',
  async createInvoice() {
    lexwareCalls++;
    seq++;
    return {
      status: 'issued',
      providerId: `lx-${tag}-${seq}`,
      invoiceNumber: `RE-${tag}-${seq}`,
    };
  },
  async readInvoice() {
    throw new Error('not used');
  },
  async createCancellation() {
    throw new Error('not used');
  },
  async markPaid() {
    return { synced: false };
  },
};

// A key that may create invoices but not read them: the invoice exists in
// Lexware, its number does not come back. Reads work again once `canRead`.
let readCalls = 0;
let canRead = false;
const writeOnly: InvoiceProvider = {
  name: 'lexoffice',
  async createInvoice(_input, hooks) {
    lexwareCalls++;
    seq++;
    const id = `lx-${tag}-${seq}`;
    await hooks?.onCreated?.(id);
    return {
      status: 'pending',
      providerId: id,
      invoiceNumber: null,
      error: `Created in Lexware (id ${id}), but reading its number failed: 403`,
    };
  },
  async readInvoice(providerId) {
    readCalls++;
    return canRead
      ? {
          status: 'issued',
          providerId,
          invoiceNumber: `RE-${providerId.slice(3)}`,
        }
      : {
          status: 'pending',
          providerId,
          invoiceNumber: null,
          error: 'reading its number failed: 403',
        };
  },
  async createCancellation() {
    throw new Error('not used');
  },
  async markPaid() {
    return { synced: false };
  },
};

// Lexware with contacts: records the contact each invoice references.
let contactCreates = 0;
let contactFails = false;
const usedContacts: (string | null)[] = [];
const withContacts: InvoiceProvider = {
  ...lexware,
  async createContact() {
    if (contactFails) throw new Error('Lexoffice POST /contacts failed: 403');
    contactCreates++;
    return `ct-${tag}-${contactCreates}`;
  },
  async createInvoice(input) {
    usedContacts.push(input.customer.contactId ?? null);
    return lexware.createInvoice(input);
  },
};

let userId = '';

async function claimWithFunds(n: number, caseType?: 'bav_cashout') {
  const [claim] = await db
    .insert(claimsTable)
    .values({
      userId,
      ...(caseType ? { caseType } : {}),
      firstName: 'Amara',
      lastName: `Dlamini${tag}${n}`,
      vsnr: `${20 + n}150390D${600 + n}`,
      lawFirmId: DEFAULT_LAW_FIRM_ID,
      handlingRoute: 'law_firm',
      currentCountry: 'South Africa',
    })
    .returning();
  setInvoiceProviderForTests(notConnected);
  await publishedDecision(claim.id, 4200);
  const funds = await FundsService.recordFundsReceived({
    claimId: claim.id,
    amountEur: 4200,
    valueDate: '2026-12-15',
  });
  return { claimId: claim.id, releaseId: funds.payoutReleaseId };
}

async function release(releaseId: string) {
  const [r] = await db
    .select()
    .from(payoutReleases)
    .where(eq(payoutReleases.id, releaseId));
  return r;
}

beforeAll(async () => {
  process.env.ATLAES_IBAN = 'DE02100100100006820101';
  clearPayoutAccountCache();
  const [u] = await db
    .insert(users)
    .values({ email: `inv-release-${tag}@example.com`, emailVerified: true })
    .returning();
  userId = u.id;
});

afterAll(() => {
  setInvoiceProviderForTests(null);
});

describe('InvoicingService.issueForRelease', () => {
  it('refuses while Lexware is not connected and adds no invoice row', async () => {
    const { claimId, releaseId } = await claimWithFunds(1);
    const before = await db
      .select()
      .from(invoices)
      .where(eq(invoices.claimId, claimId));
    expect(before).toHaveLength(1);
    expect(before[0].status).toBe('pending');

    const err = await InvoicingService.issueForRelease(releaseId, null).catch(
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(InvoicingError);
    expect((err as InvoicingError).status).toBe(409);
    const after = await db
      .select()
      .from(invoices)
      .where(eq(invoices.claimId, claimId));
    expect(after).toHaveLength(1);
  });

  it('re-runs the pending invoice in Lexware and puts its number on the release', async () => {
    const { claimId, releaseId } = await claimWithFunds(2);
    const view = await PayoutEscrowService.adminView(claimId);
    expect(view.releases[0].invoice).toMatchObject({
      status: 'pending',
      invoiceNumber: null,
    });
    // Plain words for staff, also for rows written with the old text.
    const error = view.releases[0].invoice?.error;
    expect(error).toMatch(/Settings > Lexware Office/);
    expect(error).not.toMatch(/LEXOFFICE_API_KEY/);
    const none = await new NoopInvoiceProvider().createInvoice({
      customer: { name: 'A. Example' },
    } as never);
    expect(none.error).toBe(error);

    setInvoiceProviderForTests(lexware);
    const calls = lexwareCalls;
    const inv = await InvoicingService.issueForRelease(releaseId, null);
    expect(inv.status).toBe('issued');
    expect(inv.invoiceNumber).toMatch(new RegExp(`^RE-${tag}-`));
    expect(lexwareCalls).toBe(calls + 1);
    expect((await release(releaseId)).invoiceNumber).toBe(inv.invoiceNumber);

    // One live invoice remains.
    const live = await db
      .select()
      .from(invoices)
      .where(and(eq(invoices.claimId, claimId), eq(invoices.status, 'issued')));
    expect(live).toHaveLength(1);

    const after = await PayoutEscrowService.adminView(claimId);
    expect(after.releases[0].invoice).toMatchObject({
      status: 'issued',
      invoiceNumber: inv.invoiceNumber,
      error: null,
    });

    // A second click returns the same invoice, no new Lexware call.
    const again = await InvoicingService.issueForRelease(releaseId, null);
    expect(again.id).toBe(inv.id);
    expect(lexwareCalls).toBe(calls + 1);
  });

  it('replaces a number typed in by hand once staff looked in Lexware', async () => {
    const { releaseId } = await claimWithFunds(3);
    // How releases got numbers before the admin field was removed.
    await PayoutFlowService.setInvoiceNumber(releaseId, 'HAND-123');
    expect((await release(releaseId)).invoiceNumber).toBe('HAND-123');

    setInvoiceProviderForTests(lexware);
    await expect(
      InvoicingService.issueForRelease(releaseId, null)
    ).rejects.toMatchObject({ status: 409 });
    expect((await release(releaseId)).invoiceNumber).toBe('HAND-123');
    const inv = await InvoicingService.issueForRelease(releaseId, null, {
      confirmedAbsent: true,
    });
    expect(inv.status).toBe('issued');
    expect((await release(releaseId)).invoiceNumber).toBe(inv.invoiceNumber);
  });

  it('CompanyPension: replaces such a number without asking', async () => {
    const { claimId, releaseId } = await claimWithFunds(12, 'bav_cashout');
    await PayoutFlowService.setInvoiceNumber(releaseId, 'HAND-123');
    const view = await PayoutEscrowService.adminView(claimId);
    expect(view.releases[0]).toMatchObject({
      invoiceNumber: 'HAND-123',
      typedInvoiceNumber: null,
    });
    setInvoiceProviderForTests(lexware);
    const inv = await InvoicingService.issueForRelease(releaseId, null);
    expect(inv.status).toBe('issued');
    expect((await release(releaseId)).invoiceNumber).toBe(inv.invoiceNumber);
  });

  it('a cancelled invoice leaves the open release', async () => {
    const { claimId, releaseId } = await claimWithFunds(9);
    setInvoiceProviderForTests({
      ...lexware,
      async createCancellation() {
        return {
          status: 'issued',
          providerId: `lx-c-${tag}`,
          invoiceNumber: `GS-${tag}`,
        };
      },
    });
    const inv = await InvoicingService.issueForRelease(releaseId, null);
    expect((await release(releaseId)).invoiceNumber).toBe(inv.invoiceNumber);
    await db
      .update(payoutReleases)
      .set({ matchedAt: new Date() })
      .where(eq(payoutReleases.id, releaseId));
    await db
      .update(claimsTable)
      .set({ status: 'submitted' })
      .where(eq(claimsTable.id, claimId));
    const blockers = async () =>
      (await PayoutFlowService.previewZe(userId, releaseId)).blockers;
    expect(await blockers()).not.toContain('invoice_missing');
    await InvoicingService.cancel(inv.id, {
      reissue: false,
      actorId: null,
      reason: 'wrong amount',
    });
    expect((await release(releaseId)).invoiceNumber).toBeNull();
    // Even if the number were put back, nobody signs for it.
    await PayoutFlowService.setInvoiceNumber(releaseId, inv.invoiceNumber!);
    expect(await blockers()).toContain('invoice_missing');
  });

  it('never creates a second invoice when only reading the number failed', async () => {
    const { claimId, releaseId } = await claimWithFunds(4);
    setInvoiceProviderForTests(writeOnly);
    canRead = false;
    const creates = lexwareCalls;

    const first = await InvoicingService.issueForRelease(releaseId, null);
    expect(first.status).toBe('pending');
    expect(first.providerId).toMatch(new RegExp(`^lx-${tag}-`));
    expect(first.lastError).toMatch(/Created in Lexware/);
    expect(lexwareCalls).toBe(creates + 1);

    // Clicked again while reads still fail: read again, nothing created.
    const reads = readCalls;
    const second = await InvoicingService.issueForRelease(releaseId, null);
    expect(second.id).toBe(first.id);
    expect(second.status).toBe('pending');
    expect(readCalls).toBe(reads + 1);
    expect(lexwareCalls).toBe(creates + 1);

    // Reads work (new key): the same Lexware invoice gets its number.
    canRead = true;
    const third = await InvoicingService.issueForRelease(releaseId, null);
    expect(third.id).toBe(first.id);
    expect(third).toMatchObject({
      status: 'issued',
      providerId: first.providerId,
      invoiceNumber: `RE-${first.providerId!.slice(3)}`,
      lastError: null,
    });
    expect(lexwareCalls).toBe(creates + 1);
    expect((await release(releaseId)).invoiceNumber).toBe(third.invoiceNumber);
    const live = await db
      .select()
      .from(invoices)
      .where(
        and(
          eq(invoices.claimId, claimId),
          eq(invoices.providerId, first.providerId!)
        )
      );
    expect(live).toHaveLength(1);
  });

  it("creates a client's Lexware contact once and reuses it", async () => {
    const one = await claimWithFunds(5);
    const two = await claimWithFunds(6);
    const other = await claimWithFunds(7);
    // Claims 5 and 6 are the same client (same account, same name).
    await db
      .update(claimsTable)
      .set({ lastName: `Dlamini${tag}5` })
      .where(eq(claimsTable.id, two.claimId));
    setInvoiceProviderForTests(withContacts);
    contactFails = false;
    const creates = contactCreates;
    usedContacts.length = 0;

    await InvoicingService.issueForRelease(one.releaseId, null);
    await InvoicingService.issueForRelease(two.releaseId, null);
    await InvoicingService.issueForRelease(other.releaseId, null);

    expect(contactCreates).toBe(creates + 2);
    expect(usedContacts[0]).toBe(`ct-${tag}-${creates + 1}`);
    expect(usedContacts[1]).toBe(usedContacts[0]);
    expect(usedContacts[2]).toBe(`ct-${tag}-${creates + 2}`);
    const stored = await db
      .select()
      .from(invoiceContacts)
      .where(eq(invoiceContacts.userId, userId));
    expect(stored.map((c) => c.customerKey).sort()).toEqual([
      `amara dlamini${tag}5`.toLowerCase(),
      `amara dlamini${tag}7`.toLowerCase(),
    ]);
  });

  it('still issues the invoice when the contact cannot be created', async () => {
    const { releaseId } = await claimWithFunds(8);
    setInvoiceProviderForTests(withContacts);
    contactFails = true;
    usedContacts.length = 0;
    const inv = await InvoicingService.issueForRelease(releaseId, null);
    expect(inv.status).toBe('issued');
    expect(usedContacts).toEqual([null]);
    contactFails = false;
  });

  it('404s for a release without a funds receipt', async () => {
    const err = await InvoicingService.issueForRelease(
      '00000000-0000-4000-8000-000000000000',
      null
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InvoicingError);
    expect((err as InvoicingError).status).toBe(404);
  });
});
