/**
 * Case-manager signatures for client e-mails (owner, Slack 30 Oct 2026):
 * name, role and a small headshot; GPR mails end with the Trustpilot
 * link. Headshots are served by the GPR site (apps/gpr/public/email/
 * signatures). A manager without a profile signs "Your case manager";
 * no manager at all → the team signature.
 *
 * GPR (Johannes, 23 Dec 2026): signed with the first name of the assigned
 * case manager, else the team name; Settings → "payout_signer".
 */

import type { PayoutEmailSigner } from '../gpr-payout/email-templates/layout';
import { DEFAULT_COMMUNICATION_OWNER } from '../client-updates/case-columns';
import type { PayoutSignerSetting } from '../ops-settings';
import type { PayoutProduct } from './templates';
import { PRODUCT_FIELDS } from './templates';

interface SignerProfile {
  name: string;
  role: string;
  /** File name under /email/signatures/. */
  headshot: string;
}

export const SIGNER_PROFILES: SignerProfile[] = [
  { name: 'Anna Kliem', role: 'Managing Director', headshot: 'anna-kliem.jpg' },
  {
    name: 'Christian Kliem',
    role: 'Case Manager',
    headshot: 'christian-kliem.jpg',
  },
  { name: 'Julia Kim', role: 'Case Manager', headshot: 'julia-kim.jpg' },
  {
    name: 'Johannes Kühn',
    role: 'Senior Case Manager',
    headshot: 'johannes-kuehn.png',
  },
];

/** GPR Trustbox link (owner, 30 Oct 2026). */
export const GPR_TRUSTPILOT_URL = 'https://trstp.lt/CtAJbfLICS';

function siteBase(): string {
  return (process.env.GPR_FRONTEND_URL || process.env.FRONTEND_URL || '')
    .trim()
    .replace(/\/$/, '');
}

const norm = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

/** Profile by full name, or by first name when that is unambiguous. */
export function signerProfile(
  manager: string | null | undefined
): SignerProfile | null {
  const m = norm(manager ?? '');
  if (!m) return null;
  const full = SIGNER_PROFILES.find((p) => norm(p.name) === m);
  if (full) return full;
  const byFirst = SIGNER_PROFILES.filter(
    (p) => norm(p.name).split(' ')[0] === m
  );
  return byFirst.length === 1 ? byFirst[0] : null;
}

export interface SenderIdentity {
  fromName: string;
  signer: PayoutEmailSigner;
  hasManager: boolean;
}

/**
 * The person a case is assigned to. Every claim starts with the column
 * default as its owner; without an e-mail address nobody assigned it.
 */
export function assignedManager(
  owner: string | null | undefined,
  ownerEmail: string | null | undefined
): string | null {
  const name = (owner ?? '').trim();
  if (!name) return null;
  if (name === DEFAULT_COMMUNICATION_OWNER && !(ownerEmail ?? '').trim())
    return null;
  return name;
}

/**
 * Sender display "[first name] | [brand]" and the signature; without a
 * manager "[brand] Team" with a team signature. `setting` is GPR's.
 */
export function senderIdentity(
  product: PayoutProduct,
  manager: string | null | undefined,
  setting: PayoutSignerSetting | null = null
): SenderIdentity {
  const brand = PRODUCT_FIELDS[product].brand;
  const trustpilot =
    product === 'gpr'
      ? { url: GPR_TRUSTPILOT_URL, label: 'See our reviews on Trustpilot' }
      : null;
  const name = setting?.signWith === 'team' ? '' : (manager ?? '').trim();
  if (!name) {
    const team = setting?.teamName ?? `${brand} Team`;
    return {
      fromName: team,
      hasManager: false,
      signer: { name: team, role: '', brand: '', trustpilot },
    };
  }
  const profile = signerProfile(name);
  const base = siteBase();
  const fullName = profile?.name ?? name;
  const firstName = fullName.split(/\s+/)[0];
  return {
    fromName: `${firstName} | ${brand}`,
    hasManager: true,
    signer: {
      name: setting?.signWith === 'first_name' ? firstName : fullName,
      role: profile?.role ?? 'Your case manager',
      brand,
      headshotUrl:
        profile && base ? `${base}/email/signatures/${profile.headshot}` : null,
      trustpilot,
    },
  };
}
