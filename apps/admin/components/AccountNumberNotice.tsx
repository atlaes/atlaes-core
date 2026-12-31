'use client';

import { useEffect, useState } from 'react';
import { ACCOUNT_NUMBER_REMOVED } from '@/lib/api';
import { Button } from '@/components/ui';

/** Tells the person that part of what they typed was not saved. */
export function AccountNumberNotice() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const show = () => setShown(true);
    window.addEventListener(ACCOUNT_NUMBER_REMOVED, show);
    return () => window.removeEventListener(ACCOUNT_NUMBER_REMOVED, show);
  }, []);
  return (
    <div role="status">
      {shown && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900">
          <p>
            Your text had something that looks like a bank account number. It
            was removed; the rest was saved.
          </p>
          <Button size="sm" onClick={() => setShown(false)}>
            Close
          </Button>
        </div>
      )}
    </div>
  );
}
