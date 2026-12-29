import { env } from '../../utils/env';

export const LEAD_TYPES = [
  'v0900-guide',
  'wegzug-guide',
  'claim-lead',
] as const;
export type LeadType = (typeof LEAD_TYPES)[number];

export type GuideKey = 'v0900' | 'wegzug';

export function guideKeyForType(type: LeadType): GuideKey | null {
  if (type === 'v0900-guide') return 'v0900';
  if (type === 'wegzug-guide') return 'wegzug';
  return null;
}

/** Constants carried over from gpr-lead-endpoint-v7.3.gs. */
export const leadsConfig = {
  replyTo: env.LEADS_REPLY_TO,
  fromEmail: env.LEADS_FROM_EMAIL || env.SES_FROM_EMAIL,
  notifyEmail: env.LEADS_NOTIFY_EMAIL,
  siteUrl: env.LEADS_SITE_URL.replace(/\/$/, ''),
  guides: {
    v0900: {
      location: env.LEADS_V0900_GUIDE_URL,
      pageUrl: `${env.LEADS_SITE_URL.replace(/\/$/, '')}/v0900-formular`,
      defaultWidget: 'V0900-CAPTURE',
    },
    wegzug: {
      location: env.LEADS_WEGZUG_GUIDE_URL,
      pageUrl: `${env.LEADS_SITE_URL.replace(/\/$/, '')}/rentenbeitragserstattung`,
      defaultWidget: 'WEGZUG-CAPTURE',
    },
  } satisfies Record<
    GuideKey,
    { location: string | undefined; pageUrl: string; defaultWidget: string }
  >,
};
