/**
 * Stage C §4 + §9 guard (10 Dec 2026).
 *
 * §9.1: no page on the new platform may reference a Wix-hosted asset
 * (wixstatic, filesusr, wixmp): the links still work while the Wix site
 * is alive, so only a check like this catches them. One known exception:
 * the India video (lane note of 2 Jan 2027), until it has our own hosting.
 *
 * §4.1 (D-43): ordinary sales pages — the country pages, the rules pages
 * and the partner landings — carry no ID-02 disclaimer in the body; the
 * site footer has it on every page. Form guides keep theirs (standing
 * trigger case) and are not checked here.
 *
 * §4.3: a passage offering the free do-it-yourself route also says what the
 * managed route and the fee cover, at most once per page.
 *
 * §4.4 (D-41): the /pricing timing statistic does not sit beside the DIY
 * comparison.
 */
import { describe, expect, it } from 'vitest';
import { countryPageList } from '@/content/countries';
import { INDIA_VIDEO_SRC } from '@/content/countries/india';
import { OTHER_COUNTRIES } from '@/content/pages/other-countries';
import { FORMER_YUGOSLAVIA } from '@/content/pages/former-yugoslavia';
import { PHOEBE_HERO, PHOEBE_CLOSE } from '@/content/pages/phoebe';
import { SIB_HERO } from '@/content/pages/refundsib';
import { PRICING_PLANS, PRICING_FEE_BUYS } from '@/content/pages/pricing';

const modules = {
  ...import.meta.glob('../content/**/*.ts', { eager: true }),
  ...import.meta.glob('../components/**/*-content.ts', { eager: true }),
  ...import.meta.glob('../app/**/content.ts', { eager: true }),
} as Record<string, Record<string, unknown>>;

function strings(value: unknown, out: string[], seen = new Set<unknown>()) {
  if (typeof value === 'string') out.push(value);
  else if (value && typeof value === 'object' && !seen.has(value)) {
    seen.add(value);
    for (const v of Object.values(value)) strings(v, out, seen);
  }
  return out;
}

const PRIVATE = /Germany Pension Refund is a private service/;

describe('Stage C §9 — no Wix-hosted assets', () => {
  it('references no wixstatic / filesusr / wixmp URL', () => {
    const hits = Object.entries(modules)
      .filter(([path]) => !/\.test\.ts$/.test(path))
      .flatMap(([path, mod]) =>
        strings(mod, [])
          .filter(
            (s) => s !== INDIA_VIDEO_SRC && /wixstatic|filesusr|wixmp/i.test(s)
          )
          .map((s) => `${path}: ${s}`)
      );
    expect(hits).toEqual([]);
  });
});

describe('Stage C §4 — disclaimer placement', () => {
  it('country pages carry no ID-02 disclaimer in the body', () => {
    const hits = countryPageList
      .filter((page) => PRIVATE.test(strings(page, []).join('\n')))
      .map((page) => page.slug);
    expect(hits).toEqual([]);
  });

  it('rules pages and partner landings carry none either', () => {
    const pages = {
      'other-countries': OTHER_COUNTRIES,
      'former-yugoslavia': FORMER_YUGOSLAVIA,
      'phoebe hero': PHOEBE_HERO,
      'phoebe close': PHOEBE_CLOSE,
      'refundsib hero': SIB_HERO,
    };
    const hits = Object.entries(pages)
      .filter(([, page]) => PRIVATE.test(strings(page, []).join('\n')))
      .map(([name]) => name);
    expect(hits).toEqual([]);
  });

  it('country and rules pages pair the free route with the fee, once', () => {
    const pages: Record<string, unknown> = {
      // schemaFaq only feeds the JSON-LD; it is not text on the page.
      ...Object.fromEntries(
        countryPageList.map((p) => [p.slug, { ...p, schemaFaq: undefined }])
      ),
      'other-countries': OTHER_COUNTRIES,
      'former-yugoslavia': FORMER_YUGOSLAVIA,
    };
    const hits = Object.entries(pages).flatMap(([name, page]) => {
      const passages = new Set(
        strings(page, []).filter((s) =>
          /apply directly to Deutsche Rentenversicherung/.test(s)
        )
      );
      // India words the fee its own way (handover of 30 December 2026).
      const fee =
        name === 'india'
          ? /No refund, no service fee/
          : /fee is due only after a successful refund/;
      const bare = [...passages].filter((s) => !fee.test(s));
      return [
        ...bare.map((s) => `${name}: no fee: ${s.slice(0, 160)}`),
        ...(passages.size > 1 ? [`${name}: ${passages.size} passages`] : []),
      ];
    });
    expect(hits).toEqual([]);
  });

  it('/pricing: no bare DIY line, no statistic beside the DIY comparison', () => {
    expect(strings(PRICING_PLANS, []).join('\n')).not.toMatch(
      /apply directly to Deutsche Rentenversicherung/
    );
    const feeBuys = strings(PRICING_FEE_BUYS, []).join('\n');
    expect(feeBuys).toMatch(/You could do every step of this yourself/);
    expect(feeBuys).not.toMatch(/TM-01|M-12/);
  });
});
