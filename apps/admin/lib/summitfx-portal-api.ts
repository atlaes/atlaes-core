import apiClient from './api';

/** Payment portal of the SummitFX operator (backend routes/summitfx-*). */

export type PortalStep = 'setup' | 'funding' | 'booking' | 'dispatch';
export type PortalQueue = 'setup' | 'booking' | 'dispatch';

export interface PortalRecipient {
  holder: string;
  bank: string;
  country: string;
  currency: string;
  accountLabel: string;
  accountEnding: string | null;
}

export interface FundingTransfer {
  lineId: string;
  part: number;
  parts: number;
  amountEur: number;
  /** Null: not received yet. */
  paidOn: string | null;
  expectedOn: string | null;
  reference: string;
}

export interface PortalItem {
  releaseId: string;
  payoutId: string;
  instructionVersion: number;
  recipient: PortalRecipient;
  thirdParty: boolean;
  recipientChanged: boolean;
  amountEur: number;
  queues: PortalQueue[];
  steps: PortalStep[];
  setUpOn: string | null;
  funding: {
    receivedEur: number;
    remainingEur: number;
    completedOn: string | null;
    transfers: FundingTransfer[];
  };
  bookedOn: string | null;
  earliestDispatch: string | null;
  sendAgain: boolean;
  attempt: number;
  question: { message: string; askedOn: string } | null;
  answers: { message: string; answer: string; answeredOn: string }[];
}

export interface HistoryItem {
  id: string;
  releaseId: string;
  payoutId: string;
  recipient: PortalRecipient | null;
  amountEur: number;
  amount: number;
  currency: string;
  sentOn: string;
  expectedArrival: string | null;
}

export interface PortalList {
  today: string;
  items: PortalItem[];
  /** Payout IDs begun and not to be carried out now. */
  stopped: string[];
}

const BASE = '/summitfx';
const q = (search: string) =>
  search.trim() ? { params: { q: search.trim() } } : undefined;

/** 404 while the portal is switched off, like every address of it. */
export const getPortalMe = async (): Promise<{
  historyDays: number;
}> => (await apiClient.get(`${BASE}/me`)).data;

export const getPortalPayouts = async (search: string): Promise<PortalList> =>
  (await apiClient.get(`${BASE}/payouts`, q(search))).data;

export const getPortalPayout = async (
  id: string
): Promise<{ today: string; item?: PortalItem; sent?: HistoryItem }> =>
  (await apiClient.get(`${BASE}/payouts/${id}`)).data;

export const getPortalHistory = async (
  search: string
): Promise<HistoryItem[]> =>
  (await apiClient.get(`${BASE}/history`, q(search))).data.items;

const post = async <T = { recorded: boolean }>(
  id: string,
  action: string,
  body: object
): Promise<T> =>
  (await apiClient.post(`${BASE}/payouts/${id}/${action}`, body)).data;

/** All bank details, or the one named by `field`. Each call is logged. */
export const getRecipientDetails = (
  id: string,
  instructionVersion: number,
  field?: string
) =>
  post<{ rows: { label: string; value: string }[] }>(id, 'recipient', {
    instructionVersion,
    ...(field ? { field } : {}),
  });

export const markSetUp = (id: string, instructionVersion: number) =>
  post(id, 'setup', { instructionVersion });

export const recordBooking = (
  id: string,
  body: {
    instructionVersion: number;
    bookedOn: string;
    allocations: { lineId: string; amountEur: number }[];
    receiptConfirmed: boolean;
  }
) => post(id, 'booking', body);

export const confirmDispatch = (
  id: string,
  body: {
    instructionVersion: number;
    attempt: number;
    amountEur: number;
    amount: number;
    currency: string;
    sentOn: string;
    expectedArrival: string | null;
    recipientConfirmed: boolean;
  }
) => post(id, 'dispatch', body);

export const askForDetails = (
  id: string,
  instructionVersion: number,
  message: string
) => post(id, 'question', { instructionVersion, message });

// ------------------------------------------------------------------ staff

export interface PortalOperator {
  id: string;
  email: string;
  name: string;
  active: boolean;
  invitedAt: string;
}

export interface PortalProgressRelease {
  releaseId: string;
  setUpOn: string | null;
  bookedOn: string | null;
  sentOn: string | null;
  /** What SummitFX confirmed; a manager may have corrected it since. */
  confirmed: {
    amount: number;
    currency: string;
    sentOn: string;
    expectedArrival: string | null;
  } | null;
  outstanding: string | null;
  question: { id: string; message: string; askedOn: string } | null;
  answered: { message: string; answer: string; answeredOn: string }[];
}

export interface PortalProgress {
  enabled: boolean;
  releases: PortalProgressRelease[];
}

const ADMIN = '/admin/summitfx';

export const getOperators = async (): Promise<PortalOperator[]> =>
  (await apiClient.get(`${ADMIN}/operators`)).data.data.operators;

/** `mailSent` false: access is set up, but the mail did not go out. */
export interface InvitationResult {
  id: string;
  mailSent: boolean;
}

export const inviteOperator = async (body: {
  email: string;
  firstName: string;
  lastName: string;
}): Promise<InvitationResult> =>
  (await apiClient.post(`${ADMIN}/operators`, body)).data.data;

export const sendInvitationAgain = async (
  id: string
): Promise<InvitationResult> =>
  (await apiClient.post(`${ADMIN}/operators/${id}/invitation`)).data.data;

/** Lost authenticator; also signs the operator out. */
export const resetAuthenticator = async (
  id: string
): Promise<{ reset: boolean }> =>
  (await apiClient.post(`${ADMIN}/operators/${id}/authenticator/reset`)).data
    .data;

export const removeOperator = async (id: string) =>
  (await apiClient.delete(`${ADMIN}/operators/${id}`)).data.data;

export const getPortalProgress = async (
  claimId: string
): Promise<PortalProgress> =>
  (await apiClient.get(`${ADMIN}/claims/${claimId}`)).data.data;

export const answerPortalQuestion = async (
  claimId: string,
  questionId: string,
  answer: string
) =>
  (
    await apiClient.post(
      `${ADMIN}/claims/${claimId}/questions/${questionId}/answer`,
      { answer }
    )
  ).data.data;

export const takeBookingBack = async (
  claimId: string,
  releaseId: string,
  reason: string
) =>
  (
    await apiClient.post(
      `${ADMIN}/claims/${claimId}/releases/${releaseId}/booking/void`,
      { reason }
    )
  ).data.data;
