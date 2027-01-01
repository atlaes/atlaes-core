/** A draft with the same name or VSNR: a person decides (S4). */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable } from '../../drizzle/schema/claims';
import { moneyWorld } from '../../test/money';
import { setInvoiceProviderForTests } from '../invoicing';
import { StatementImportService } from '.';

const w = moneyWorld();
const recheck = () =>
  StatementImportService.recheckOpenLines(w.firmId(), w.ids.manager);

beforeAll(async () => {
  setInvoiceProviderForTests({
    name: 'none',
    createInvoice: async () => ({
      status: 'pending',
      providerId: null,
      invoiceNumber: null,
    }),
  } as never);
  await w.start();
});
afterAll(async () => {
  await w.stop();
  setInvoiceProviderForTests(null);
});

/** A case with a decision, and a draft as given. */
async function beside(
  amount: number,
  draft: Partial<typeof claimsTable.$inferInsert>
) {
  const c = await w.newCase();
  const [row] = await db
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, c.id));
  const d = await w.newCase({
    status: 'draft',
    submittedAt: null,
    lawFirmRef: null,
    lastName: row.lastName,
    ...draft,
  });
  await w.decide(c.id, amount);
  return { c, d, row };
}

it('name and amount do not book while a draft has the name', async () => {
  const { c, d } = await beside(5101, {});
  const { lines } = await w.credits([[c.name, 5101]]);
  await recheck();
  const line = await w.line(lines[0]);
  expect(line).toMatchObject({
    status: 'unmatched',
    claimId: null,
    matchReason: 'ambiguous',
    // Never the draft.
    suggestedClaimIds: [c.id],
  });
  expect((line.matchEvidence as { why: string }).why).toContain(
    d.id.slice(0, 8)
  );
  expect(await w.releases(c.id)).toHaveLength(0);
  // A person decides; nothing is ever booked on the draft.
  await w.assign(lines[0], c.id);
  expect(await w.releases(c.id)).toHaveLength(1);
  expect(await w.releases(d.id)).toHaveLength(0);
});

it('the VSNR of a draft keeps it with a person as well, whatever its firm', async () => {
  const { c, d, row } = await beside(5102, {
    lastName: 'Somebodyelse',
    lawFirmId: null,
  });
  await db
    .update(claimsTable)
    .set({ vsnr: row.vsnr })
    .where(eq(claimsTable.id, d.id));
  const { lines } = await w.credits([[`${c.vsnr} ${c.name}`, 5102]]);
  await recheck();
  expect((await w.line(lines[0])).status).toBe('unmatched');
  await db.delete(claimsTable).where(eq(claimsTable.id, d.id));
  await recheck();
  expect((await w.line(lines[0])).status).toBe('matched');
});

it('the Aktenzeichen with the full name still books', async () => {
  const { c } = await beside(5103, {});
  const { lines } = await w.credits([[c.text, 5103]]);
  await recheck();
  expect(await w.line(lines[0])).toMatchObject({
    status: 'matched',
    claimId: c.id,
  });
});

it('a draft with another name changes nothing', async () => {
  const { c } = await beside(5104, { firstName: 'Ana', lastName: 'Example' });
  const { lines } = await w.credits([[c.name, 5104]]);
  await recheck();
  expect((await w.line(lines[0])).status).toBe('matched');
});
