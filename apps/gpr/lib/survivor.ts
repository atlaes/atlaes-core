/**
 * Surviving-spouse claim helpers (Johannes' survivor intake handover,
 * 17 Dec 2026). Pure, so the wizard and the tests share them.
 */

/** "12 Aug 2025" for a YYYY-MM-DD date. */
export function formatDayMonthYear(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  return `${d} ${months[m - 1]} ${y}`;
}

/**
 * The message under the issue date, or null when it is fine. The copy must
 * have been issued after the death (Johannes' handover 17 Dec 2026, §06).
 */
export function issueDateError(
  issueDate: string,
  dateOfDeath: string | undefined | null
): string | null {
  if (!issueDate || !dateOfDeath) return null;
  if (issueDate > dateOfDeath) return null;
  return `Please check that this is the certificate’s issue date, not your wedding date. If your copy was issued on or before ${formatDayMonthYear(dateOfDeath)}, please request a newly issued copy from the registry office and upload it here.`;
}
