'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { disputePayment } from '@/lib/reconciliation-api';
import { Button, ErrorText, Field, inputClass } from '@/components/ui';

/**
 * A possible duplicate the evidence does not settle: passed on to a manager.
 * From then on only a manager can assign or dismiss it.
 */
export function DisputeDuplicate({
  id,
  onChanged,
}: {
  id: string;
  onChanged: () => void;
}) {
  const [reason, setReason] = useState('');
  const mark = useMutation({
    mutationFn: () => disputePayment(id, reason.trim()),
    onSuccess: onChanged,
  });
  return (
    <section className="space-y-2 border-t border-gray-100 pt-3">
      <Field
        label="Not clear whether it is a duplicate? Mark it as disputed"
        htmlFor={`dispute-${id}`}
      >
        <input
          id={`dispute-${id}`}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="What is unclear, and what you have checked"
          className={inputClass}
        />
      </Field>
      <p className="text-xs text-gray-500">
        After that only a manager can assign or dismiss it.
      </p>
      <Button
        size="sm"
        disabled={reason.trim().length < 3 || mark.isPending}
        onClick={() => mark.mutate()}
      >
        Mark as disputed
      </Button>
      {mark.isError && (
        <ErrorText error={mark.error} fallback="Could not mark it" />
      )}
    </section>
  );
}
