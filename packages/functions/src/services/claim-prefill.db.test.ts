/** Suggestions for a new claim from the eligibility check (task 173). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { eq } from 'drizzle-orm';
import claimPrefillRoutes from '../routes/claim-prefill';
import { claimsTable } from '../drizzle/schema/claims';
import { leads } from '../drizzle/schema/leads';
import { users } from '../drizzle/schema/shared';
import { AuthService } from '../utils/auth';
import { db } from '../utils/db';
import { prefillFromAnswers } from './claim-prefill';
import { ClaimsApplicationService } from './claims-application';
import { countryIso } from './law-firm-pack';
import {
  createEligibilitySignup,
  eligibilityCheckSchema,
} from './leads/gpr-eligibility';
import { inheritPartnerFromLeads } from './partners';

const tag = `claim-prefill-${Date.now()}`;
const people: { id: string; email: string }[] = [];

async function person() {
  const email = `${tag}-${people.length}@example.com`;
  const [u] = await db
    .insert(users)
    .values({ email, emailVerified: true, authProvider: 'magic_link' })
    .returning();
  people.push({ id: u.id, email });
  return people[people.length - 1];
}

const answers = {
  citizenship: 'PH',
  residence: 'US',
  lastContributionMonth: '2023-04',
  germanMonths: 'lt60',
  contributionMonths: 38,
};

const signUp = (
  email: string,
  a: Record<string, unknown> = answers,
  attestedAt = '2026-12-30T10:00:00.000Z'
) =>
  createEligibilitySignup(
    email,
    eligibilityCheckSchema.parse({
      ruleSet: 'GPR-ELIG-2026-11-10',
      result: 'PROCEED',
      answers: a,
      attestedAt,
    })
  );

const app = new Hono().route('/api/claims', claimPrefillRoutes);
const read = async (claimId: string, who: { id: string; email: string }) => {
  const { accessToken } = AuthService.generateTokens({
    userId: who.id,
    email: who.email,
    emailVerified: true,
    role: 'user',
  });
  const res = await app.request(`/api/claims/${claimId}/prefill`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const body = (await res.json()) as { prefill?: unknown };
  return { status: res.status, prefill: body.prefill };
};

async function draft(who: { id: string }, claimType?: string) {
  const { id } = await ClaimsApplicationService.createClaim(
    who.id,
    undefined,
    'drv_refund'
  );
  if (claimType)
    await ClaimsApplicationService.updateClaim(id, who.id, {
      claimType,
    } as never);
  return id;
}

afterAll(async () => {
  for (const p of people) {
    await db.delete(leads).where(eq(leads.email, p.email));
    await db.delete(claimsTable).where(eq(claimsTable.userId, p.id));
  }
});

describe('GET /api/claims/:id/prefill', () => {
  let client: { id: string; email: string };
  let claimId: string;

  beforeAll(async () => {
    client = await person();
    await signUp(client.email);
    await inheritPartnerFromLeads(client.id, client.email);
    claimId = await draft(client, 'own_refund');
  });

  it('suggests the answers of the sign-up and leaves the claim as it is', async () => {
    expect(await read(claimId, client)).toEqual({
      status: 200,
      prefill: {
        nationality: 'Philippines',
        currentCountry: 'US',
        germanContributionMonths: 38,
      },
    });
    expect(
      await ClaimsApplicationService.getClaim(claimId, client.id)
    ).toMatchObject({
      nationality: null,
      currentCountry: null,
      germanContributionMonths: null,
    });
  });

  it('takes the newest sign-up', async () => {
    const other = await person();
    await signUp(other.email);
    await signUp(
      other.email,
      { citizenship: 'IN', residence: 'IN' },
      '2026-12-31T10:00:00.000Z'
    );
    await inheritPartnerFromLeads(other.id, other.email);
    const id = await draft(other, 'own_refund');
    expect((await read(id, other)).prefill).toEqual({
      nationality: 'India',
      currentCountry: 'IN',
    });
  });

  it('suggests nothing before the claim type, for a surviving spouse or after the order', async () => {
    expect((await read(await draft(client), client)).prefill).toEqual({});
    expect(
      (await read(await draft(client, 'surviving_spouse'), client)).prefill
    ).toEqual({});
    const ordered = await draft(client, 'own_refund');
    await db
      .update(claimsTable)
      .set({ status: 'submitted' })
      .where(eq(claimsTable.id, ordered));
    expect((await read(ordered, client)).prefill).toEqual({});
  });

  it('suggests nothing from a sign-up nobody has proven the address of', async () => {
    const other = await person();
    await signUp(other.email);
    const id = await draft(other, 'own_refund');
    expect((await read(id, other)).prefill).toEqual({});
  });

  it('refuses another client and a visitor without a session', async () => {
    expect((await read(claimId, await person())).status).toBe(404);
    expect((await app.request(`/api/claims/${claimId}/prefill`)).status).toBe(
      401
    );
  });
});

describe('prefillFromAnswers', () => {
  it('leaves the nationality to the passport with two citizenships', () => {
    expect(prefillFromAnswers({ ...answers, secondCitizenship: 'US' })).toEqual(
      { currentCountry: 'US', germanContributionMonths: 38 }
    );
  });

  it('uses the calculator’s months', () => {
    const estimate = {
      mode: 'calc',
      firstMonth: '2020-03',
      months: 24,
      span: 38,
      region: 'west',
      incomeEntered: 4000,
      incomeCurrency: 'EUR',
      estimateEur: 9000,
    };
    expect(
      prefillFromAnswers({
        citizenship: 'PH',
        residence: 'PH',
        estimate,
      }).germanContributionMonths
    ).toBe(24);
  });

  it('gives a name the pack reads back as the same country', () => {
    for (const code of ['TR', 'XK', 'BA', 'KR', 'US', 'MK', 'VN', 'CI']) {
      const { nationality } = prefillFromAnswers({
        citizenship: code,
        residence: code,
      });
      expect(countryIso(nationality)).toBe(code);
    }
  });

  it('leaves out a name the pack would misread, and keeps the residence', () => {
    // `countryIso` reads "Russia" as the retired code SU.
    expect(prefillFromAnswers({ citizenship: 'RU', residence: 'RU' })).toEqual({
      currentCountry: 'RU',
    });
  });

  it('gives nothing for unknown countries or records it cannot read', () => {
    expect(prefillFromAnswers({ citizenship: 'QX', residence: 'QX' })).toEqual(
      {}
    );
    expect(prefillFromAnswers(null)).toEqual({});
    expect(prefillFromAnswers({ citizenship: 'PH' })).toEqual({});
  });

  it('a wrong number of months never costs the sign-up record', () => {
    const parsed = eligibilityCheckSchema.parse({
      ruleSet: 'x',
      result: 'PROCEED',
      answers: { ...answers, contributionMonths: 9999 },
      attestedAt: '2026-12-30T10:00:00.000Z',
    });
    expect(parsed.answers.citizenship).toBe('PH');
    expect(parsed.answers.contributionMonths).toBeUndefined();
  });
});
