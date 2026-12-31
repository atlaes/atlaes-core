import apiClient from './api';
import type { TaskPerson } from '@/lib/staff-tasks-api';

/** Actions of a DRV letter (backend: routes/letter-actions-admin.ts). */

export type ActionKind =
  | 'no_action'
  | 'share_with_client'
  | 'confirm_with_client'
  | 'request_documents'
  | 'request_information'
  | 'start_clarification'
  | 'start_child_periods'
  | 'start_deregistration'
  | 'internal'
  | 'follow_up'
  | 'forward_documents'
  | 'change_office'
  | 'record_decision'
  | 'notify_client';
export type ActionStatus = 'open' | 'done' | 'not_needed';
export type LinkRole = 'reminder' | 'original';

export interface ActionCounts {
  total: number;
  /** Open ones the letter waits for. */
  required: number;
  optional: number;
  reviewed: boolean;
  /** Next steps taken: not offered a second time. */
  steps: ActionKind[];
}

export interface LetterAction {
  id: string;
  letterId: string;
  letterFileName: string;
  kind: ActionKind;
  kindLabel: string;
  required: boolean;
  title: string;
  person: string | null;
  period: string | null;
  instructions: string | null;
  officeDeadline: string | null;
  currentDeadline: string | null;
  /** What each letter about it says, its own one first. */
  deadlines: {
    letterId: string;
    fileName: string;
    role: 'own' | LinkRole;
    /** On the paper; null: not known. */
    letterDate: string | null;
    deadline: string | null;
    counts: boolean;
  }[];
  /** Why the earlier of several deadlines counts; null: the order is clear. */
  deadlineUnsure: 'undated' | 'same_date' | null;
  /** One letter gives this deadline, which had passed when it was linked. */
  passedDeadline: string | null;
  status: ActionStatus;
  outcome: string | null;
  evidence: string | null;
  request: { id: string; state: string; dueDate: string | null } | null;
  task: { id: string; dueDate: string; owner: TaskPerson | null } | null;
  links: {
    letterId: string;
    fileName: string;
    role: LinkRole;
    deadline: string | null;
    note: string | null;
  }[];
  createdAt: string;
  createdBy: string | null;
  settledAt: string | null;
  settledBy: string | null;
  history: {
    event: string;
    by: string | null;
    text: string | null;
    details: Record<string, unknown> | null;
    at: string;
  }[];
}

export interface LetterActionList {
  /** False: this letter keeps the single next step. */
  applicable: boolean;
  actions: LetterAction[];
  others: LetterAction[];
  counts: ActionCounts | null;
  review: { at: string; by: string | null; note: string } | null;
  claimOffice: string | null;
  /** On the paper of this letter, confirmed or read. */
  letterDate: string | null;
  offices: string[];
  /** After recording a change of office. */
  transfer?: { current: boolean; office: string };
}

export interface NewAction {
  /** Made by the screen: a second click adds nothing. */
  id: string;
  kind: ActionKind;
  title: string | null;
  required: boolean;
  person: string | null;
  period: string | null;
  instructions: string | null;
  officeDeadline: string | null;
  dueDate: string | null;
  ownerId: string | null;
  outcome: string | null;
}

export const actionsKey = (letterId: string) => [
  'admin-letter-actions',
  letterId,
];

const base = (letterId: string) => `/admin/letters/${letterId}/actions`;
const post = async (url: string, body: object): Promise<LetterActionList> =>
  (await apiClient.post(url, body)).data;

export const getLetterActions = async (
  letterId: string
): Promise<LetterActionList> => (await apiClient.get(base(letterId))).data;

export const addAction = (letterId: string, input: NewAction) =>
  post(base(letterId), input);
export const changeAction = async (
  letterId: string,
  actionId: string,
  input: {
    dueDate?: string;
    /** Of the letter `deadlineLetterId`; null: it gives none. */
    officeDeadline?: string | null;
    deadlineLetterId?: string;
    ownerId?: string | null;
    required?: boolean;
    reason: string | null;
  }
): Promise<LetterActionList> =>
  (await apiClient.patch(`${base(letterId)}/${actionId}`, input)).data;
export const settleAction = (
  letterId: string,
  actionId: string,
  input: {
    result: 'done' | 'not_needed';
    outcome: string;
    evidence: string | null;
  }
) => post(`${base(letterId)}/${actionId}/settle`, input);
export const reopenAction = (
  letterId: string,
  actionId: string,
  reason: string
) => post(`${base(letterId)}/${actionId}/reopen`, { reason });
export const finishReview = (
  letterId: string,
  input: { note: string; blankPages: number[] }
) => post(`${base(letterId)}/review`, input);
export const recordOffice = (
  letterId: string,
  input: { office: string; eventDate: string; note: string | null }
) => post(`${base(letterId)}/office`, input);
export const linkLetter = (
  letterId: string,
  input: {
    actionId: string;
    role: LinkRole;
    deadline: string | null;
    letterDate: string | null;
    urgent: boolean;
    note: string | null;
  }
) => post(`${base(letterId)}/links`, input);
