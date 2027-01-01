import apiClient from './api';

// Client for /api/admin/move-check: what was under way when the platform
// was updated, for managers (backend services/move-check).

export type MoveKind =
  | 'updates'
  | 'requests'
  | 'intake'
  | 'law_firm'
  | 'payouts'
  | 'settings'
  | 'tasks';

export interface MoveItem {
  claimId: string | null;
  name: string;
  detail: string | null;
}

export interface MoveLine {
  key: string;
  kind: MoveKind;
  /** A person has to do something about each of them. */
  action: boolean;
  count: number;
  /** The first 200. */
  items: MoveItem[];
}

export interface MoveCheck {
  updatedAt: string | null;
  lines: MoveLine[];
  /** Payout e-mails to clients about payouts from before the update. */
  mails: {
    /** A manager let them go. */
    sending: boolean;
    nextRun: string;
    /** Stands for the list on the screen; sent back with the confirmation. */
    seen: string;
  };
}

export const MOVE_CHECK_KEY = ['move-check'];

export async function getMoveCheck(): Promise<MoveCheck> {
  const { data } = await apiClient.get('/admin/move-check');
  return data.check;
}

export async function setOlderMails(
  input: { send: true; seen: string } | { send: false }
): Promise<void> {
  await apiClient.post('/admin/move-check/mails', input);
}

export async function openOlderTasks(): Promise<{
  opened: number;
  stillMissing: number;
}> {
  const { data } = await apiClient.post('/admin/move-check/tasks', {
    confirm: true,
  });
  return data;
}
