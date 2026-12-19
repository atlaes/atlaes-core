import payoutApi from '@/lib/payout-api';
import { DEADLINE_COPY } from './copy';

/** Opens the official decision full size in a new tab. */
export async function openDecision(decisionId: string): Promise<void> {
  // Opened before the request so the browser does not block the tab.
  const tab = window.open('', '_blank');
  try {
    const url = await payoutApi.decisionDocumentUrl(decisionId);
    if (!url) throw new Error(DEADLINE_COPY.openFailed);
    if (tab) {
      tab.opener = null;
      tab.location.href = url;
    } else window.location.href = url;
  } catch (e) {
    tab?.close();
    throw e;
  }
}

/** Saves the official decision as a file. */
export async function downloadDecision(decisionId: string): Promise<void> {
  const url = await payoutApi.decisionDocumentUrl(decisionId, true);
  if (!url) throw new Error(DEADLINE_COPY.openFailed);
  // Served as an attachment, so the page itself stays open.
  window.location.href = url;
}
