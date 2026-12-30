/**
 * Owner filter of the follow-up lists, and one row per claim on the client
 * list. Pure, so list, counts and tests share the same rules.
 *
 * The owner of an action is text a person typed: "Karl", a full name or an
 * e-mail address. The same person must not be three owners in the filter,
 * so the text is matched with the staff list where that is unambiguous.
 */

import type { FollowUpItem, FollowUpReason } from './follow-ups';

export interface FollowUpOwner {
  /** A staff id, `name:<text>` for someone else, or 'none'. */
  key: string;
  label: string;
}

export const NO_OWNER: FollowUpOwner = { key: 'none', label: 'No owner' };

interface StaffPerson {
  id: string;
  email: string;
  name: string | null;
}

const plain = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

/** Whose an entry is, from the text of its owner. */
export function ownerResolver(
  staff: StaffPerson[]
): (text: string | null) => FollowUpOwner {
  const find = (value: string, of: (s: StaffPerson) => string | undefined) => {
    const hits = staff.filter((s) => plain(of(s) ?? '') === value);
    return hits.length === 1 ? hits[0] : undefined;
  };
  return (text) => {
    const value = plain(text ?? '');
    if (!value) return NO_OWNER;
    const person =
      find(value, (s) => s.email) ??
      find(value, (s) => s.name ?? undefined) ??
      // A first name alone, when only one person has it.
      find(value, (s) => s.name?.trim().split(/\s+/)[0]);
    return person
      ? { key: person.id, label: person.name ?? person.email }
      : { key: `name:${value}`, label: text!.trim() };
  };
}

/** Everyone who has an entry, by name; "No owner" last. */
export function ownersOf(
  items: { ownerRef: FollowUpOwner }[]
): FollowUpOwner[] {
  const byKey = new Map(items.map((i) => [i.ownerRef.key, i.ownerRef]));
  return [...byKey.values()].sort(
    (a, b) =>
      Number(a.key === NO_OWNER.key) - Number(b.key === NO_OWNER.key) ||
      a.label.localeCompare(b.label)
  );
}

/**
 * One row per claim: a scheduled update, a client task and a promise can
 * fall together, but it is one client to write to. The row takes the
 * earliest date and keeps every reason with its own. `items`: soonest first.
 */
export function mergeByClaim(items: FollowUpItem[]): FollowUpItem[] {
  const rows = new Map<string, FollowUpItem>();
  for (const item of items) {
    const reason: FollowUpReason = {
      kind: item.kind,
      label: item.label,
      dueDate: item.dueDate,
      overdueDays: item.overdueDays,
    };
    const row = rows.get(item.claimId);
    if (row) row.reasons!.push(reason);
    else rows.set(item.claimId, { ...item, reasons: [reason] });
  }
  return [...rows.values()];
}
