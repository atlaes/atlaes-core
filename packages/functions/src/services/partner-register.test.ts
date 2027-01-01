import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { knownPartnerId, resolveAttribution } from './partner-attribution';
import {
  INITIAL_LINKS,
  INITIAL_PARTNERS,
  buildRegister,
  linkValue,
  resetPartnerRegister,
  setPartnerRegister,
} from './partner-register';

afterEach(resetPartnerRegister);

const sqlRows = (table: string): (string | null)[][] => {
  const sql = fs.readFileSync(
    path.join(__dirname, '../drizzle/migrations/0153_partners.sql'),
    'utf8'
  );
  const insert = new RegExp(
    `INSERT INTO "shared"."${table}"[^;]*?VALUES\\n([^;]*?)\\nON CONFLICT[^;]*DO NOTHING;`
  ).exec(sql)![1];
  return insert
    .split(',\n')
    .map((line) =>
      [...line.matchAll(/'((?:[^']|'')*)'|(NULL)/g)].map((m) =>
        m[2] ? null : m[1]
      )
    );
};

describe('partner register', () => {
  it('starts in the database exactly as it was in the code', () => {
    expect(sqlRows('partners')).toEqual(
      INITIAL_PARTNERS.map((p) => [p.id, p.label, p.terms])
    );
    expect(sqlRows('partner_links')).toEqual(
      INITIAL_LINKS.map((l) => [
        l.kind,
        l.value,
        l.medium ?? '',
        l.partner,
        l.placement,
        l.review,
      ])
    );
    expect(INITIAL_PARTNERS).toHaveLength(15);
  });

  it('stores its values as they are looked up', () => {
    for (const l of INITIAL_LINKS)
      expect(linkValue(l.kind, l.value)).toBe(l.value);
  });

  it('matches with what managers entered', () => {
    expect(resolveAttribution([{ utmSource: 'newsite' }]).partner).toBeNull();
    setPartnerRegister(
      buildRegister(
        [...INITIAL_PARTNERS, { id: 'newsite', label: 'New', terms: 'paid' }],
        [
          ...INITIAL_LINKS,
          {
            kind: 'utm_source_medium',
            value: 'newsite',
            medium: 'blog',
            partner: 'newsite',
            placement: 'newsite-blog',
            review: null,
          },
        ]
      )
    );
    expect(knownPartnerId('newsite')).toBe('newsite');
    expect(
      resolveAttribution([{ utmSource: 'New_Site', utmMedium: 'Blog' }])
    ).toMatchObject({
      partner: 'newsite',
      placement: 'newsite-blog',
      matchedBy: 'utm_source_medium',
    });
  });

  it('credits visits from before a partner became inactive, not later ones', () => {
    setPartnerRegister(
      buildRegister(
        INITIAL_PARTNERS.map((p) =>
          p.id === 'creet'
            ? { ...p, inactiveSince: '2026-12-10T00:00:00.000Z' }
            : p
        ),
        INITIAL_LINKS
      )
    );
    const visit = (at?: string) =>
      resolveAttribution([{ utmSource: 'creet', at }]);
    expect(visit('2026-12-09T10:00:00Z').partner).toBe('creet');
    expect(visit('2026-12-11T10:00:00Z')).toMatchObject({
      partner: null,
      review: ['No longer an active partner: Creet'],
    });
    expect(visit().partner).toBeNull();
    // Still a known partner: what was credited stays.
    expect(knownPartnerId('creet')).toBe('creet');
  });
});
