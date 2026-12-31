/**
 * What is still going on with a claim and therefore protects it from the
 * retention rules: from the trial run, from the deletion and from the notice
 * to an inactive client. This is the one list; services/privacy/
 * open-matters.ts says for each entry how it is found. A new procedure with
 * an end of its own gets an entry in both and a test.
 */
export const OPEN_MATTERS = {
  objection_open: 'An objection against a rejection is open',
  rejection_open:
    'A rejection is not decided yet, or its objection deadline still runs',
  refiling_open: 'A second application is planned, prepared or not decided yet',
  return_open: 'A returned payment or a reported transfer is not settled',
  release_hold: 'A payout is stopped',
  correction_hold: 'The claim is stopped for a correction',
  complaint_open: 'A complaint to the pension office is open',
  withdrawal_open:
    'The client withdrew from the contract; its end is not recorded yet',
  client_request_open: 'A request to the client is not finished',
  staff_task_open: 'A staff task about it is open',
  letter_action_open: 'Something a letter asks for is not done yet',
  internal_review_open: 'An internal question is not answered',
  client_update_open: 'An update to the client is due and not sent yet',
  signature_waiting: 'A document is waiting for the signature of the client',
  letter_unmatched:
    'A letter that may belong to the claim is not assigned to a claim yet',
  clarification_open: 'A Kontenklärung with the pension office is not finished',
  child_raising_open: 'The forms about raising children are not finished',
  service_check_open: 'A check of another German pension is open',
  inactive_review_open: 'The review of the order without an answer is open',
  friend_reward_open:
    'A reward for a referred friend is not decided or not paid yet',
  partner_hold_open: 'It is not decided yet who introduced the client',
} as const;
export type OpenMatter = keyof typeof OPEN_MATTERS;
