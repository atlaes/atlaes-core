'use client';

import { useEffect, useState } from 'react';
import type { ClientUpdateTask } from '@/lib/client-emails-api';
import { Button, Field, formatDate, inputClass } from '@/components/ui';

/**
 * From six months on an update says what happens next and by which date. The
 * server refuses it without the two; this fills them in and puts the
 * sentence in the text.
 */
export function NextStepFields({
  task,
  today,
  pending,
  disabled,
  onSave,
}: {
  task: ClientUpdateTask;
  today: string;
  pending: boolean;
  disabled: boolean;
  onSave: (step: { what: string; date: string }) => void;
}) {
  const stored = task.nextStep;
  const [what, setWhat] = useState(stored?.what ?? '');
  const [date, setDate] = useState(stored?.date ?? '');
  useEffect(() => {
    setWhat(stored?.what ?? '');
    setDate(stored?.date ?? '');
  }, [stored?.what, stored?.date]);
  if (!stored) return null;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-3">
        <Field
          label="What happens next"
          htmlFor={`task-step-${task.id}`}
          hint="Continues the sentence &quot;We&apos;ll …&quot;, for example: call the pension office again"
        >
          <input id={`task-step-${task.id}`} value={what} maxLength={300} onChange={(e) => setWhat(e.target.value)} className={inputClass} />
        </Field>
        <Field
          label="By"
          htmlFor={`task-step-date-${task.id}`}
          hint={
            stored.planned === undefined
              ? undefined
              : stored.planned
                ? `The day of the planned step with the pension office: ${formatDate(stored.planned)}`
                : 'No open step with the pension office is planned. Plan it first: log a call under "DRV calls" with the day as "Next follow-up"'
          }
        >
          <input id={`task-step-date-${task.id}`} type="date" min={today} value={date} onChange={(e) => setDate(e.target.value)} className={`${inputClass} max-w-[200px]`} />
        </Field>
      </div>
      <Button size="sm" disabled={disabled || pending || what.trim().length < 3 || !date} onClick={() => onSave({ what: what.trim(), date })}>
        {pending ? 'Saving…' : 'Put the step in the text'}
      </Button>
    </div>
  );
}
