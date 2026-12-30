import apiClient from './api';
import type { TaskPerson } from './staff-tasks-api';

/** Internal reviews (backend routes/internal-reviews-admin.ts). */
export const ADVICE_CHANNELS = {
  phone: 'Phone',
  email: 'E-mail',
  meeting: 'Meeting',
  chat: 'Chat',
  letter: 'Letter',
  other: 'Other',
} as const;
export type AdviceChannel = keyof typeof ADVICE_CHANNELS;

export interface InternalReview {
  id: string;
  claimId: string;
  /** recorded: an internal decision, without a task. */
  state: 'open' | 'answered' | 'recorded';
  question: string | null;
  passage: string | null;
  letter: { id: string; fileName: string } | null;
  requestedBy: TaskPerson | null;
  createdAt: string;
  reviewer: TaskPerson | null;
  /** YYYY-MM-DD, while open. */
  dueDate: string | null;
  overdue: boolean;
  advice: { from: string; on: string; channel: AdviceChannel } | null;
  /** The answer or decision, then its corrections. */
  answers: { id: string; text: string; by: TaskPerson | null; at: string }[];
  allowed: { answer: boolean; correct: boolean };
}

export interface ReviewRequestInput {
  question: string;
  passage: string | null;
  letterId: string | null;
  reviewerId: string;
  requestId: string;
}

export interface DecisionInput {
  decision: string;
  adviceFrom: string;
  adviceOn: string;
  adviceChannel: AdviceChannel;
  question: string | null;
  passage: string | null;
  requestId: string;
}

const BASE = '/admin/internal-reviews';

export async function getInternalReviews(
  claimId: string
): Promise<InternalReview[]> {
  const { data } = await apiClient.get(`${BASE}/claims/${claimId}`);
  return data.reviews;
}

export async function getReviewOptions(): Promise<{
  reviewers: TaskPerson[];
  defaultReviewerId: string | null;
}> {
  const { data } = await apiClient.get(`${BASE}/options`);
  return data;
}

export async function askForReview(
  claimId: string,
  input: ReviewRequestInput
): Promise<InternalReview> {
  const { data } = await apiClient.post(
    `${BASE}/claims/${claimId}/requests`,
    input
  );
  return data.review;
}

export async function recordDecision(
  claimId: string,
  input: DecisionInput
): Promise<InternalReview> {
  const { data } = await apiClient.post(
    `${BASE}/claims/${claimId}/decisions`,
    input
  );
  return data.review;
}

/** The first answer, or (once there is one) a correction beside it. */
export async function writeAnswer(
  id: string,
  kind: 'answer' | 'corrections',
  answer: string
): Promise<InternalReview> {
  const { data } = await apiClient.post(`${BASE}/${id}/${kind}`, { answer });
  return data.review;
}
