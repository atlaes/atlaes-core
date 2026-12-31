'use client';

import './staff-view.css';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { closeStaffView } from '@/lib/staff-view-api';
import {
  ENDED_TEXT,
  STAFF_VIEW_EVENT,
  STAFF_VIEW_KEY,
  endStaffView,
  isOver,
  readStaffView,
  staffViewShows,
  type StaffView,
} from '@/lib/staff-view';

/** Ends the view here and on the server, then goes back to the case. */
async function leave(view: StaffView) {
  endStaffView();
  if (view.token) await closeStaffView(view.token);
  if (view.returnUrl) window.location.assign(view.returnUrl);
}

/** Makes the tab an ordinary one again. */
function forget() {
  window.sessionStorage.removeItem(STAFF_VIEW_KEY);
  window.location.assign('/');
}

const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  });

/**
 * Around every page. Nothing for clients; in a staff tab (lib/staff-view.ts)
 * the banner that stays on top, and a notice in place of the page once the
 * view is over or the page is not part of it.
 */
export function StaffViewGate({ children }: { children: ReactNode }) {
  const pathname = usePathname() || '/';
  // Read after mounting: the server does not know about the tab.
  const [view, setView] = useState<StaffView | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      clearTimeout(timer);
      const now = readStaffView();
      setView(now);
      if (now && !isOver(now))
        timer = setTimeout(
          () => endStaffView(),
          Math.max(0, Date.parse(now.expiresAt) - Date.now())
        );
    };
    read();
    // Back from the browser's page cache, or awake after a sleep.
    const events = [STAFF_VIEW_EVENT, 'pageshow', 'focus'];
    events.forEach((e) => window.addEventListener(e, read));
    return () => {
      clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, read));
    };
  }, []);

  if (!view || pathname === '/staff-view') return <>{children}</>;
  if (isOver(view))
    return (
      <main className="staff-view-notice" role="alert">
        <h1>Staff view ended</h1>
        <p>{ENDED_TEXT}</p>
        <div>
          {view.returnUrl ? (
            <a href={view.returnUrl}>Back to the case</a>
          ) : null}
          <button type="button" onClick={forget}>
            Go to the website
          </button>
        </div>
      </main>
    );
  return (
    <>
      <div className="staff-view-banner" role="status">
        <p>
          <strong>Staff view – read only.</strong> This is what the client sees
          for this claim. Nothing you do here is saved or sent. Account numbers
          are shortened. Ends at {timeOf(view.expiresAt)}.
          {view.accountShowsOtherClaim
            ? ' The client has another claim, and their own account opens on that one.'
            : ''}
        </p>
        <button type="button" onClick={() => leave(view)}>
          Back to the case
        </button>
      </div>
      {staffViewShows(view, pathname) ? (
        children
      ) : (
        <main className="staff-view-notice">
          <h1>Not part of the staff view</h1>
          <p>The staff view shows the client&apos;s account and claim only.</p>
          <div>
            <a href={view.startPath}>Back to the client&apos;s account</a>
          </div>
        </main>
      )}
    </>
  );
}
