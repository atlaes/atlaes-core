import axios from 'axios';
import type { StaffView } from './staff-view';

// Not the client's API client: these two calls belong to no session.
const BASE = `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001'}/api/customer-view`;

export async function openStaffView(
  code: string
): Promise<Omit<StaffView, 'ended'>> {
  const { data } = await axios.post(`${BASE}/open`, { code });
  return {
    token: data.token,
    expiresAt: data.expiresAt,
    claimId: data.claimId,
    startPath: data.startPath,
    returnUrl: data.returnUrl,
    accountShowsOtherClaim: !!data.accountShowsOtherClaim,
  };
}

/** Best effort; without it the view ends by itself. */
export async function closeStaffView(token: string): Promise<void> {
  await axios.post(`${BASE}/end`, { token }, { timeout: 3000 }).catch(() => {});
}
