import { useState } from 'react';
import { changesToConfirm, type AwardChange } from '@/lib/admin-api';
import { Button, ErrorText, formatDate } from '@/components/ui';

const WHAT: Record<AwardChange['what'], string> = {
  amount: 'amount',
  award: 'further award / awarded before',
  date: 'decision date',
  rest: 'task “Part of the refund has not arrived” completed',
  carried: 'award',
};

/**
 * Why a status was not changed. Where staff who are not managers changed the
 * record so that less money is missing, or one payout holds the money of two
 * awards, the manager checks and confirms.
 */
export function StatusError({ error, pending, onConfirm }: { error: unknown; pending: boolean; onConfirm: (key: string) => void }) {
  // Belongs to one list: another list has another key and is ticked again.
  const [checked, setChecked] = useState<string | null>(null);
  const confirm = changesToConfirm(error);
  if (!confirm) return <ErrorText error={error} fallback="Could not update" />;
  const { changes, key } = confirm;
  return (
    <div className="space-y-3 rounded-md border border-amber-300 bg-amber-50 p-3">
      <ErrorText error={error} fallback="Please check these changes" />
      <ul className="space-y-2 text-sm text-gray-900">
        {changes.map((c, i) => (
          <li key={i}>
            <p>
              Decision {c.decisionDate ? `of ${formatDate(c.decisionDate)}` : 'without a date'}, {WHAT[c.what]}: {c.from}{c.what === 'carried' ? '; ' : ' → '}{c.to}
            </p>
            {c.what !== 'carried' && (
              <p className="text-xs text-gray-600">
                {c.by ?? 'Unknown'}, {formatDate(c.at, true)}
                {c.note ? ` · “${c.note}”` : ''}
              </p>
            )}
          </li>
        ))}
      </ul>
      <label className="flex items-center gap-2 text-sm text-gray-900">
        <input type="checkbox" checked={checked === key} onChange={(e) => setChecked(e.target.checked ? key : null)} />
        I have checked these changes
      </label>
      <Button variant="primary" size="sm" disabled={pending || checked !== key} onClick={() => onConfirm(key)}>
        Confirm and mark completed
      </Button>
    </div>
  );
}
