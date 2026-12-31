import { a1002Kind } from './a1002';
import { evidenceKind } from './evidence';
import { officeRequestKind } from './office-requests';
import type { ReminderKind } from './types';

/** Every sequence the daily job runs. A new one: one entry here. */
export const REMINDER_KINDS: readonly ReminderKind[] = [
  a1002Kind,
  evidenceKind,
  officeRequestKind,
];

export const kindOf = (key: string): ReminderKind | undefined =>
  REMINDER_KINDS.find((k) => k.key === key);
