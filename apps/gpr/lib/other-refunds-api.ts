import apiClient from './api';
import type { AccountCase, AccountStatusKind } from './account-api';

/** Backend routes/service-checks.ts. The texts come from there. */
export type CheckStage =
  | 'in_review'
  | 'more_information'
  | 'inconclusive'
  | 'finding'
  | 'waiting'
  | 'available'
  | 'on_hold'
  | 'closed';

export interface RefundCheck {
  id: string;
  employer: string | null;
  stage: CheckStage;
  label: string;
  heading: string | null;
  paragraphs: string[];
  line: string | null;
  files: string[];
  helpAsked: boolean;
  canAdd: boolean;
  canTakeNextStep: boolean;
  nextStepWanted: boolean;
  requestedAt: string;
}

export interface OtherRefunds {
  text: {
    section: string;
    ticks: string[];
    button: string;
    noPayslip: string;
    later: string;
    laterLine: string;
    another: string;
  };
  help: {
    title: string;
    intro: string;
    statement: string;
    email: string;
    team: string;
  };
  card: { title: string; paragraphs: string[] } | null;
  later: boolean;
  canAsk: boolean;
  employers: string[];
  checks: RefundCheck[];
  email: { subject: string; body: string } | null;
}

export interface CheckAsk {
  employer: string;
  /** Adds to this check; null starts one. */
  checkId: string | null;
}

export const PAGE = '/account/other-refunds';
const url = (path: string) => `/account/other-refunds/${path}`;

export async function getOtherRefunds(
  claimId: string
): Promise<OtherRefunds | null> {
  const { data } = await apiClient.get(url(claimId));
  return data.otherRefunds ?? null;
}

export async function sendCheckFiles(
  claimId: string,
  ask: CheckAsk,
  files: File[]
): Promise<void> {
  const form = new FormData();
  for (const file of files) form.append('files', file);
  if (ask.employer.trim()) form.append('employer', ask.employer.trim());
  if (ask.checkId) form.append('checkId', ask.checkId);
  await apiClient.post(url(`${claimId}/files`), form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
}

export async function askForHelp(
  claimId: string,
  ask: CheckAsk,
  message: string
): Promise<void> {
  await apiClient.post(url(`${claimId}/help`), { ...ask, message });
}

export async function maybeLater(claimId: string): Promise<void> {
  await apiClient.post(url(`${claimId}/later`));
}

export async function takeNextStep(checkId: string): Promise<void> {
  await apiClient.post(url(`checks/${checkId}/next-step`));
}

/**
 * What the home page shows. An invitation never stands beside a decision to
 * review or a payout; checks the client asked for stay in their place.
 */
export function homeSection(
  data: OtherRefunds | null | undefined,
  account: Pick<AccountCase, 'stage' | 'closed' | 'stopped' | 'updatesEnded'>
): 'checks' | 'card' | 'later' | null {
  if (!data) return null;
  if (data.checks.length) return 'checks';
  const quiet =
    account.stage === 'preparing' ||
    account.stage === 'submitted' ||
    account.closed ||
    account.updatesEnded;
  if (!data.card || !quiet || account.stopped) return null;
  return data.later ? 'later' : 'card';
}

export const chipKind = (stage: CheckStage): AccountStatusKind =>
  stage === 'more_information'
    ? 'warn'
    : stage === 'available' || stage === 'finding'
      ? 'ok'
      : 'info';

/** The link of one check on the home page. */
export const checkLink = (c: Pick<RefundCheck, 'stage'>): string =>
  c.stage === 'more_information'
    ? 'Upload additional documents'
    : 'View assessment';
