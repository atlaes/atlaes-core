/**
 * Signatures of the payout e-mails.
 *
 * GPR (Johannes, 24 Dec 2026): always the team, never the assigned case
 * manager; names in Settings → "payout_signer". Ends with the Trustpilot
 * link.
 *
 * CompanyPension (owner, Slack 30 Oct 2026): the case manager's name, role
 * and a small headshot, served by the GPR site (apps/gpr/public/email/
 * signatures). A manager without a profile signs "Your case manager"; no
 * manager at all → the team signature.
 */

import type { PayoutEmailSigner } from '../gpr-payout/email-templates/layout';
import {
  DEFAULT_PAYOUT_SIGNER,
  type PayoutSignerSetting,
} from '../ops-settings';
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

export function siteBase(): string {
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

/** The photo of a person with a profile; null: none, or no site address. */
export function signerHeadshotUrl(name: string): string | null {
  const profile = signerProfile(name);
  const base = siteBase();
  return profile && base
    ? `${base}/email/signatures/${profile.headshot}`
    : null;
}

export interface SenderIdentity {
  fromName: string;
  signer: PayoutEmailSigner;
  hasManager: boolean;
}

/**
 * Sender display name and signature. GPR: the names from the settings,
 * whoever the case is assigned to. CompanyPension: "[first name] | [brand]"
 * and the case manager's signature, else "[brand] Team".
 */
export function senderIdentity(
  product: PayoutProduct,
  manager: string | null | undefined,
  names: PayoutSignerSetting = DEFAULT_PAYOUT_SIGNER
): SenderIdentity {
  const brand = PRODUCT_FIELDS[product].brand;
  const trustpilot =
    product === 'gpr'
      ? { url: GPR_TRUSTPILOT_URL, label: 'See our reviews on Trustpilot' }
      : null;
  if (product === 'gpr') {
    return {
      fromName: names.senderName,
      hasManager: false,
      signer: { name: names.teamName, role: '', brand: '', trustpilot },
    };
  }
  const name = (manager ?? '').trim();
  if (!name) {
    const team = `${brand} Team`;
    return {
      fromName: team,
      hasManager: false,
      signer: { name: team, role: '', brand: '', trustpilot },
    };
  }
  const profile = signerProfile(name);
  const fullName = profile?.name ?? name;
  return {
    fromName: `${fullName.split(/\s+/)[0]} | ${brand}`,
    hasManager: true,
    signer: {
      name: fullName,
      role: profile?.role ?? 'Your case manager',
      brand,
      headshotUrl: signerHeadshotUrl(name),
      trustpilot,
    },
  };
}
