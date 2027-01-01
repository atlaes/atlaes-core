'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  recordGivenUp,
  withdrawGivenUp,
  type ClaimRetention,
} from '@/lib/privacy-api';
import { REASONS, givenUpActions, labelOf } from '@/lib/privacy-rules';
import {
  nameOf,
  todayBerlin,
  useRefreshPrivacy,
} from '@/components/PrivacyRequestsCard';
import {
  Button,
  ErrorText,
  Field,
  formatDate,
  inputClass,
} from '@/components/ui';

/**
 * Claim page, managers: what is still open and protects the claim from the
 * retention rules, and the entry that a second application was given up.
 */
export function ClaimProtection({
  claimId,
  facts,
}: {
  claimId: string;
  facts: ClaimRetention;
}) {
  const refresh = useRefreshPrivacy();
  const [form, setForm] = useState<'record' | 'withdraw' | null>(null);
  const [on, setOn] = useState('');
  const [text, setText] = useState('');
  const newest = facts.givenUp[0];
  const can = givenUpActions(facts);
  const open = (next: typeof form) => {
    setForm(next);
    setOn('');
    setText('');
  };
  const save = useMutation({
    mutationFn: () =>
      form === 'withdraw'
        ? withdrawGivenUp(newest.id, text.trim())
        : recordGivenUp(claimId, { on, evidence: text.trim() }),
    onSuccess: () => {
      open(null);
      refresh();
    },
  });
  const id = (field: string) => `given-up-${claimId}-${field}`;
  return (
    <div className="space-y-2">
      {facts.open.length > 0 && (
        <div className="text-sm text-gray-800">
          <p>Still open, so the claim is protected from deletion:</p>
          <ul className="list-disc pl-5">
            {facts.open.map((key) => (
              <li key={key}>{labelOf(REASONS, key)}</li>
            ))}
          </ul>
        </div>
      )}
      {facts.givenUp.map((g) => (
        <p key={g.id} className="break-words text-xs text-gray-500">
          Second application given up on {formatDate(g.on)}: {g.evidence} ·{' '}
          {nameOf(g.by)}, {formatDate(g.at, true)}
          {g.withdrawn &&
            `. Withdrawn by ${nameOf(g.withdrawn.by)}, ${formatDate(g.withdrawn.at, true)}: ${g.withdrawn.reason}`}
        </p>
      ))}
      {!form ? (
        (can.record || can.withdraw) && (
          <div className="flex flex-wrap gap-2">
            {can.record && (
              <Button size="sm" onClick={() => open('record')}>
                Second application given up
              </Button>
            )}
            {can.withdraw && (
              <Button size="sm" onClick={() => open('withdraw')}>
                Withdraw “given up”
              </Button>
            )}
          </div>
        )
      ) : (
        <form
          className="space-y-3 rounded-md border border-gray-200 bg-white p-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          {form === 'record' && (
            <Field
              label="Given up on"
              htmlFor={id('on')}
              hint="Only for the retention rules. The claim does not change and nobody is told: withdraw the application at the pension office first if it is still pending there."
            >
              <input
                id={id('on')}
                type="date"
                required
                max={todayBerlin()}
                className={inputClass}
                value={on}
                onChange={(e) => setOn(e.target.value)}
              />
            </Field>
          )}
          <Field
            label={form === 'record' ? 'What shows it' : 'Why'}
            htmlFor={id('text')}
          >
            <textarea
              id={id('text')}
              required
              rows={2}
              maxLength={1000}
              className={inputClass}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </Field>
          {save.isError && (
            <ErrorText error={save.error} fallback="Could not save" />
          )}
          <div className="flex gap-2">
            <Button
              type="submit"
              size="sm"
              variant="primary"
              disabled={save.isPending || !text.trim()}
            >
              Save
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => open(null)}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
