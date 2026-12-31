import type { CustomerViewEntry } from './customer-view-api';

/** What became of one view, for the managers' log. */
export function customerViewState(
  v: Pick<CustomerViewEntry, 'openedAt' | 'endedAt' | 'expiresAt'>,
  now = new Date()
): string {
  if (!v.openedAt) return 'Not opened';
  if (v.endedAt) return 'Ended by the viewer';
  return new Date(v.expiresAt) > now ? 'Open now' : 'Ended after 15 minutes';
}
