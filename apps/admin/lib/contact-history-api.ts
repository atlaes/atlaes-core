import apiClient from './api';

// Client for routes/contact-history-admin.ts (handover ch. 10).

export interface ContactEntryView {
  id: string;
  at: string | null;
  on: string | null;
  direction: 'out' | 'in' | 'office';
  channel: 'email' | 'phone' | 'written' | 'portal';
  kind:
    | 'client_update'
    | 'message'
    | 'payout'
    | 'reminder'
    | 'identity'
    | 'guide'
    | 'optional'
    | 'office_contact'
    | 'request'
    | 'answer'
    | 'ended'
    | 'letter'
    | 'choice';
  code: string | null;
  text: string | null;
  claimId: string | null;
}

export interface OptionalEmailView {
  id: string;
  kind: string;
  status: 'planned' | 'sending' | 'sent' | 'cancelled';
  dueOn: string;
  plannedOn: string;
  movedReason: 'spacing' | null;
  cancelReason: string | null;
  sentAt: string | null;
}

export interface ContactHistoryView {
  permission: {
    state: 'given' | 'opted_out' | 'not_given';
    from: 'optional' | 'review' | 'reminders' | null;
    /** Entered by staff, so staff may take it back. */
    byStaff: boolean;
    since: string | null;
  };
  stop:
    | 'not_given'
    | 'opted_out'
    | 'no_address'
    | 'privacy'
    | 'contact_paused'
    | 'payment_problem'
    | null;
  optional: OptionalEmailView[];
  claims: { claimId: string; label: string }[];
  entries: ContactEntryView[];
  more: boolean;
}

const path = (claimId: string) => `/admin/contact-history/claims/${claimId}`;

export async function getContactHistory(
  claimId: string
): Promise<ContactHistoryView> {
  const { data } = await apiClient.get(path(claimId));
  return data.history;
}

export async function setOptionalOptOut(
  claimId: string,
  input: { optedOut: boolean; note: string }
): Promise<void> {
  await apiClient.put(`${path(claimId)}/opt-out`, input);
}
