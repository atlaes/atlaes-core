import type { ReviewState } from './review-api';
import type { EligibilityLeadListItem } from './eligibility-leads-api';

/**
 * Texts and rules of the "Order and uploads" card and of the free-review
 * line, without React. Tested from packages/functions
 * (services/order-screen-rules.test.ts); this app has no test runner.
 */

type OrderState = Pick<
  ReviewState,
  'order' | 'papersMissing' | 'uncheckedUploads'
>;

/** Older and other claims have none of the three: no card. */
export const showOrderCard = (s: OrderState): boolean =>
  !!s.order || s.papersMissing.length > 0 || s.uncheckedUploads.length > 0;

/** For the preview; the upload allows PDF, PNG and JPEG. */
export function fileTypeOf(fileName: string): string {
  const name = fileName.toLowerCase();
  if (name.endsWith('.pdf')) return 'application/pdf';
  return name.endsWith('.png') ? 'image/png' : 'image/jpeg';
}

export function earlyStartText(earlyStart: boolean | null): string {
  if (earlyStart === null) return 'not asked';
  return earlyStart ? 'yes' : 'no';
}

/** Why the claim cannot be approved yet; null = nothing in the way. */
export function approvalStop(s: OrderState): string | null {
  if (s.papersMissing.length)
    return `Still missing: ${s.papersMissing.map((p) => p.label).join(', ')}`;
  if (s.uncheckedUploads.length) return 'Verify the flagged uploads first';
  return null;
}

type Lead = Pick<EligibilityLeadListItem, 'followUp' | 'repliedAt'>;

/** Owner and due date of a free review's task, and who replied. */
export function followUpText(
  lead: Lead,
  day: (iso: string | null) => string
): string[] {
  const task = lead.followUp?.task;
  const out: string[] = [];
  if (task) {
    out.push(`Owner: ${task.owner ?? 'nobody yet'}`);
    if (task.status === 'open') out.push(`Due ${day(task.dueDate)}`);
    else out.push(task.status === 'done' ? 'Task done' : 'Task closed');
  } else if (!lead.repliedAt) out.push('No task');
  if (lead.repliedAt)
    out.push(
      `Replied ${day(lead.repliedAt)}${lead.followUp?.repliedBy ? ` by ${lead.followUp.repliedBy}` : ''}`
    );
  return out;
}
