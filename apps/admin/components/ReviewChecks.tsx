'use client';

import { useEffect, useState } from 'react';
import type { ReviewCheck, ReviewState } from '@/lib/review-api';
import { a1002AgeText, checkHint } from '@/lib/review-check-rules';
import { Button, Field, formatDate, inputClass } from '@/components/ui';

/**
 * The GPR checklist: every point is answered on its own and saved at once.
 * The five decisions about the certified A1002 stand together, with the
 * certification date.
 */
export function ReviewChecks({
  state,
  busy,
  onAnswer,
  onCertifiedOn,
}: {
  state: ReviewState;
  busy: boolean;
  onAnswer: (
    check: ReviewCheck,
    answer: 'ok' | 'not_ok' | null,
    note: string | null
  ) => void;
  onCertifiedOn: (certifiedOn: string | null) => void;
}) {
  const checks = state.checks ?? [];
  const editable = state.status !== 'approved';
  const row = (c: ReviewCheck) => (
    <CheckRow
      key={`${c.key}:${c.version}`}
      check={c}
      disabled={busy || !editable || c.noDocument}
      onAnswer={(answer, note) => onAnswer(c, answer, note)}
    />
  );
  return (
    <div className="space-y-3">
      <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
        Checked
      </p>
      {checks.filter((c) => c.group !== 'a1002').map(row)}
      <div className="space-y-3 rounded-md border border-gray-200 p-3">
        <p className="font-medium">Certified A1002: five separate decisions</p>
        {checks.filter((c) => c.group === 'a1002').map(row)}
        <CertifiedOn state={state} busy={busy} onSave={onCertifiedOn} />
      </div>
    </div>
  );
}

function CheckRow({
  check,
  disabled,
  onAnswer,
}: {
  check: ReviewCheck;
  disabled: boolean;
  onAnswer: (answer: 'ok' | 'not_ok' | null, note: string | null) => void;
}) {
  const [note, setNote] = useState<string | null>(null);
  const hint = checkHint(check);
  const writing = note !== null;
  const choose = (answer: 'ok' | 'not_ok') => {
    if (check.answer === answer && !check.fromEarlierApproval)
      return onAnswer(null, null);
    if (answer === 'not_ok') return setNote(check.note ?? '');
    setNote(null);
    onAnswer(answer, null);
  };
  return (
    <div role="group" aria-label={check.label}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <span className="min-w-0 flex-1">
          {check.label}
          {hint && (
            <span className="ml-1 text-xs text-amber-700">({hint})</span>
          )}
        </span>
        <span className="flex gap-1">
          <Button
            size="sm"
            variant={check.answer === 'ok' ? 'primary' : 'ghost'}
            aria-pressed={check.answer === 'ok'}
            disabled={disabled}
            onClick={() => choose('ok')}
          >
            In order
          </Button>
          <Button
            size="sm"
            variant={check.answer === 'not_ok' ? 'danger' : 'ghost'}
            aria-pressed={check.answer === 'not_ok'}
            className={
              check.answer === 'not_ok' ? 'bg-red-50 ring-1 ring-red-300' : ''
            }
            disabled={disabled}
            onClick={() => choose('not_ok')}
          >
            Not in order
          </Button>
        </span>
      </div>
      {check.answeredAt && (
        <p className="text-xs text-gray-500">
          {formatDate(check.answeredAt, true)}
          {check.answeredBy ? ` · ${check.answeredBy}` : ''}
          {check.note ? ` · ${check.note}` : ''}
        </p>
      )}
      {writing && (
        <div className="mt-1 flex flex-wrap gap-2">
          <input
            aria-label={check.notePrompt ?? 'What is wrong? (optional)'}
            placeholder={check.notePrompt ?? 'What is wrong? (optional)'}
            className={inputClass}
            maxLength={1000}
            value={note}
            autoFocus
            onChange={(e) => setNote(e.target.value)}
          />
          <Button
            size="sm"
            disabled={disabled || (!!check.notePrompt && !note.trim())}
            onClick={() => {
              onAnswer('not_ok', note.trim() || null);
              setNote(null);
            }}
          >
            Save
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setNote(null)}>
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
}

function CertifiedOn({
  state,
  busy,
  onSave,
}: {
  state: ReviewState;
  busy: boolean;
  onSave: (certifiedOn: string | null) => void;
}) {
  const a = state.a1002;
  const [value, setValue] = useState(a?.certifiedOn ?? '');
  useEffect(() => setValue(a?.certifiedOn ?? ''), [a?.certifiedOn, a?.version]);
  if (!a) return null;
  const age = a1002AgeText(a, (iso) => formatDate(iso));
  const off = busy || !a.version || !!state.release.firmSubmittedAt;
  return (
    <div>
      <Field
        label="Certification date on the form"
        htmlFor="review-certified-on"
      >
        <div className="flex gap-2">
          <input
            id="review-certified-on"
            type="date"
            max={a.receivedOn ?? undefined}
            className={inputClass}
            value={value}
            disabled={off}
            onChange={(e) => setValue(e.target.value)}
          />
          <Button
            size="sm"
            disabled={off || value === (a.certifiedOn ?? '')}
            onClick={() => onSave(value || null)}
          >
            Save
          </Button>
        </div>
      </Field>
      <p
        className={`mt-1 text-xs ${age.warn ? 'text-amber-700' : 'text-gray-500'}`}
      >
        {age.text}
      </p>
    </div>
  );
}
