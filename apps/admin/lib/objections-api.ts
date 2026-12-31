import apiClient from './api';
import type {
  ObjectionAction,
  ObjectionOutcome,
  ObjectionState,
  ReviewDecision,
} from './objection-rules';
import type { TaskPerson } from './staff-tasks-api';

/** Objections (backend routes/objections-admin.ts), by their rejection. */

export interface ObjectionView {
  objection: {
    state: ObjectionState;
    version: number;
    filedOn: string | null;
    agreement: {
      on: string;
      scope: string;
      costs: string;
      by: TaskPerson | null;
    } | null;
    review: {
      on: string | null;
      opened: boolean;
      decision: ReviewDecision | null;
      note: string | null;
      by: TaskPerson | null;
      at: string | null;
    };
    outcome: {
      value: ObjectionOutcome;
      on: string;
      note: string | null;
      by: TaskPerson | null;
    } | null;
  } | null;
  /** Filed before the updates existed: they start when a manager says so. */
  canStart: boolean;
  updates: {
    everyDays: number;
    nextOn: string | null;
    draftWaits: boolean;
    onHold: string | null;
  };
  allowed: { decide: boolean; review: boolean };
}

const BASE = '/admin/objections';

export const getObjection = async (id: string): Promise<ObjectionView> =>
  (await apiClient.get(`${BASE}/${id}`)).data;

export const saveObjection = (
  id: string,
  action: ObjectionAction,
  body: object
) =>
  action === 'agreement'
    ? apiClient.put(`${BASE}/${id}/agreement`, body)
    : apiClient.post(`${BASE}/${id}/${action}`, body);
