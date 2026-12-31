'use client';

import { useState } from 'react';
import { ManagerOnly } from '@/components/ManagerOnly';
import { Button, inputClass } from '@/components/ui';
import { NEWS_LABEL, type NewsTick } from '@/lib/client-update-rules';

/** Shown once the server asked: does this e-mail tell the good news? */
export function NewsBox({ tick, text, onChange }: { tick: NewsTick | null; text: string; onChange: (tick: NewsTick) => void }) {
  if (!tick || tick.text !== text) return null;
  return (
    <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-0.5" checked={tick.told} onChange={(e) => onChange({ ...tick, told: e.target.checked })} />
        <span>{NEWS_LABEL[tick.news]}</span>
      </label>
      <p className="mt-1 text-xs">Filled in from the wording: check it, then send. With the tick, later updates do not announce it again.</p>
    </div>
  );
}

/** The text names other days than the plan, and a manager says they are right. */
export function FollowUpOverride({ followUp, pending, onSend }: {
  followUp: { key: string; reason: string };
  pending: boolean;
  onSend: (override: { key: string; reason: string }) => void;
}) {
  const [reason, setReason] = useState('');
  return (
    <ManagerOnly capability="updates.override_follow_up" text="Are the dates in the text right? A manager can send it with a reason.">
      <div className="space-y-2 rounded-md border border-gray-200 px-3 py-2 text-sm">
        <label className="block space-y-1">
          <span className="text-gray-700">Every date named above is right. Reason (required)</span>
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} className={inputClass} />
        </label>
        <Button size="sm" disabled={pending || reason.trim().length < 3} onClick={() => onSend({ key: followUp.key, reason: reason.trim() })}>
          Send with these dates
        </Button>
      </div>
    </ManagerOnly>
  );
}
