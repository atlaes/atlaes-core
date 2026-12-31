'use client';

import { useEffect, useRef, useState } from 'react';
import { apiErrorMessage } from '@/lib/api';
import { openStaffView } from '@/lib/staff-view-api';
import {
  ENDED_TEXT,
  StaffViewError,
  codeFromHash,
  saveStaffView,
} from '@/lib/staff-view';

/** Where "View as customer" in the admin app leads: #code=… opens the view. */
export default function StaffViewPage() {
  const [error, setError] = useState('');
  // The code works once, and React may run the effect twice.
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const code = codeFromHash(window.location.hash);
    window.history.replaceState(null, '', window.location.pathname);
    if (!code) {
      setError(ENDED_TEXT);
      return;
    }
    openStaffView(code)
      .then((view) => {
        saveStaffView(view);
        // A full load: nothing of a session of this browser stays in memory.
        window.location.replace(view.startPath);
      })
      .catch((e) =>
        setError(
          e instanceof StaffViewError
            ? e.message
            : apiErrorMessage(e, 'The staff view could not be opened.')
        )
      );
  }, []);

  return (
    <main className="staff-view-notice" role={error ? 'alert' : 'status'}>
      <h1>Staff view</h1>
      <p>{error || 'Opening the client’s account…'}</p>
    </main>
  );
}
