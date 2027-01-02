/**
 * What is not asked because the claim or another part answers it. In doubt
 * the question is asked. The server leaves such a question out of its part,
 * so the client's page and the staff card need to know nothing of it. Pure.
 */

import { countryIso } from '../law-firm-pack';
import type { Applicant } from './forms';

/** Keys of questions of the part "About you" that are left out. */
export type Settled = ReadonlySet<string>;
export const NOTHING_SETTLED: Settled = new Set();

/** V0800, 1: "Wohnsitz am 18.5.1990". */
const DAY_1990 = '1990-05-18';

/** The form asks for the last German address only from abroad. */
export const isGermany = (country?: string | null): boolean =>
  countryIso(country) === 'DE';

export function settledBy(claim: Partial<Applicant>): Settled {
  const out = new Set<string>();
  if (claim.sex) out.add('sex');
  if (claim.dateOfBirth && claim.dateOfBirth > DAY_1990)
    out.add('residence1990');
  // "letzter Wohnsitz im Inland (bei Aufenthalt im Ausland)"
  const inGermany = isGermany(claim.currentCountry);
  if (inGermany || claim.germanCity?.trim()) out.add('lastGermanTown');
  if (inGermany) out.add('lastGermanState');
  return out;
}

/**
 * EU, EEA and Switzerland, with their parts overseas. With the United
 * Kingdom, which was a member in the years most children of our clients were
 * raised: staff decide. "EU" itself can be what a client wrote.
 */
const EU_EEA_CH = new Set(
  (
    'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO ' +
    'SK SI ES SE IS LI NO CH GB EU AX GF GI GP MF MQ RE YT'
  ).split(' ')
);

/** countryIso can answer with an old code: 'FX' for "France". */
const today = (iso: string): string =>
  new Intl.Locale(`und-${iso}`).region ?? iso;

/**
 * V0800, 6.3: only for children raised there. `countries`: as the client
 * wrote them in 6.1. A country we do not know could be one of them.
 */
export const maybeRaisedInEu = (countries: readonly string[]): boolean =>
  !countries.length ||
  countries.some((c) => {
    const iso = countryIso(c);
    return !iso || EU_EEA_CH.has(today(iso));
  });
