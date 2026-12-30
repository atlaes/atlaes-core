/**
 * Follow-ups page, apart from React. Tested in
 * packages/functions/src/utils/follow-ups-rules.test.ts.
 */
import type { FollowUpItem, FollowUpList } from './follow-ups-api';

/** The list the page opens on: who writes to clients sees those first. */
export const defaultFollowUpList = (role: string | undefined): FollowUpList =>
  role === 'case_manager' ? 'client' : 'office';

/** Tells two claims of the same name apart. */
export const caseReference = (
  i: Pick<FollowUpItem, 'claimId' | 'lawFirmRef'>
): string =>
  i.lawFirmRef ? `AZ ${i.lawFirmRef}` : `Claim ${i.claimId.slice(0, 8)}`;
