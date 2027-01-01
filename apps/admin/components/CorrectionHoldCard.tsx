'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  getCorrectionHold,
  saveCorrectionHold,
  type CorrectionHold,
  type FirmAnswer,
} from '@/lib/correction-holds-api';
import {
  answerBody,
  holdLines,
  holdStatus,
  postedLine,
} from '@/lib/correction-hold-rules';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  formatDate,
  inputClass,
} from '@/components/ui';

type Form = 'open' | 'answer' | 'settle';

/**
 * Claim page (GPR): hold a case the law firm already has while its data is
 * corrected, record what the firm says about its copies, and resume. The
 * server decides who may do what (backend services/correction-holds.ts).
 * Nobody writes to the firm.
 */
export function CorrectionHoldCard({
  claimId,
  onChanged,
  wrap,
}: {
  claimId: string;
  onChanged: () => void;
  wrap: (body: React.ReactNode) => React.ReactNode;
}) {
  const query = useQuery({
    queryKey: ['admin-claim', claimId, 'correction-hold'],
    queryFn: () => getCorrectionHold(claimId),
  });
  const [form, setForm] = useState<Form | null>(null);
  const save = useMutation({
    mutationFn: (x: { path: Form | 'resume'; body: Record<string, unknown> }) =>
      saveCorrectionHold(claimId, x.path, x.body),
    onSuccess: () => {
      setForm(null);
      query.refetch();
      onChanged();
    },
    // A refused resume can have sent the case back to the check.
    onError: () => {
      query.refetch();
      onChanged();
    },
  });
  if (query.isLoading) return wrap(<Spinner />);
  const state = query.data;
  if (!state)
    return wrap(
      <ErrorText error={query.error} fallback="Could not load the hold" />
    );
  const { allowed, open } = state;
  const status = holdStatus(state);
  const close = () => {
    save.reset();
    setForm(null);
  };
  const submit = (path: Form, body: Record<string, unknown>) =>
    save.mutate({ path, body });
  const formProps = { busy: save.isPending, onCancel: close };

  return wrap(
    <div className="space-y-3">
      {status && open ? (
        <div
          role="status"
          className={`rounded-md p-3 text-sm ${status.tone === 'bad' ? 'bg-red-50 text-red-900' : 'bg-amber-50 text-amber-900'}`}
        >
          <p className="font-medium">{status.text}</p>
          <p className="mt-1">{status.next}</p>
          <p className="mt-2 whitespace-pre-wrap break-words">
            Reason: {open.reason}
          </p>
          <Lines hold={open} />
        </div>
      ) : (
        !form && (
          <p className="text-sm text-gray-500">
            {allowed.open
              ? 'Hold the case as soon as a detail in the pack may be wrong. The law firm can then neither download nor post it, and the ATLAES check starts again.'
              : 'No hold.'}
          </p>
        )
      )}

      {form === 'open' && (
        <TextForm
          {...formProps}
          label="Why is the case held? (stays internal)"
          button="Hold submission"
          onSave={(reason) => submit('open', { reason })}
        />
      )}
      {form === 'answer' && open && (
        <AnswerForm
          {...formProps}
          hold={open}
          onSave={(body) => submit('answer', body)}
        />
      )}
      {form === 'settle' && open && (
        <TextForm
          {...formProps}
          label="What was done about the posted application?"
          button="Record outcome and end the hold"
          onSave={(outcome) => submit('settle', { holdId: open.id, outcome })}
        />
      )}

      {!form && (
        <div className="flex flex-wrap gap-2">
          {allowed.open && (
            <Button size="sm" onClick={() => setForm('open')}>
              Hold submission
            </Button>
          )}
          {(allowed.answer || allowed.changeAnswer) && (
            <Button size="sm" onClick={() => setForm('answer')}>
              {allowed.changeAnswer
                ? 'Correct the law firm’s answer'
                : 'Record the law firm’s answer'}
            </Button>
          )}
          {allowed.resume && open && (
            <Button
              size="sm"
              variant="primary"
              disabled={save.isPending}
              onClick={() =>
                save.mutate({ path: 'resume', body: { holdId: open.id } })
              }
            >
              {save.isPending ? 'Saving…' : 'Resume submission'}
            </Button>
          )}
          {allowed.settle && (
            <Button size="sm" onClick={() => setForm('settle')}>
              Record outcome
            </Button>
          )}
        </div>
      )}
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}

      {state.history.length > 0 && (
        <ul className="divide-y divide-gray-100">
          {state.history.map((h) => (
            <li key={h.id} className="py-3 text-sm text-gray-700">
              <p className="whitespace-pre-wrap break-words">{h.reason}</p>
              <Lines hold={h} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Lines({ hold }: { hold: CorrectionHold }) {
  return (
    <ul className="mt-1 space-y-0.5 break-words text-xs opacity-80">
      {holdLines(hold, (iso) => formatDate(iso, true)).map((l) => (
        <li key={l}>{l}</li>
      ))}
    </ul>
  );
}

function TextForm({
  label,
  button,
  busy,
  onSave,
  onCancel,
}: {
  label: string;
  button: string;
  busy: boolean;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState('');
  return (
    <form
      className="space-y-3 rounded-md bg-gray-50 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim() && !busy) onSave(text.trim());
      }}
    >
      <Field label={label} htmlFor="correction-hold-text">
        <textarea
          id="correction-hold-text"
          rows={3}
          maxLength={5000}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className={inputClass}
        />
      </Field>
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={!text.trim() || busy}>
          {busy ? 'Saving…' : button}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function AnswerForm({
  hold,
  busy,
  onSave,
  onCancel,
}: {
  hold: CorrectionHold;
  busy: boolean;
  onSave: (body: Record<string, unknown>) => void;
  onCancel: () => void;
}) {
  // Held before the firm had a pack: only "not posted" can be recorded.
  const hadPack = hold.filingState === 'downloaded';
  const [answer, setAnswer] = useState<FirmAnswer | ''>('');
  const [copiesSetAside, setCopies] = useState(false);
  const [postedVersion, setVersion] = useState(
    String(hold.downloadedVersion ?? '')
  );
  const [note, setNote] = useState('');
  const takeBack = hold.firmAnswer === 'posted' && answer === 'not_posted';
  const body = answerBody({
    holdId: hold.id,
    answer,
    copiesSetAside,
    postedVersion,
    note,
  });
  return (
    <form
      className="space-y-3 rounded-md bg-gray-50 p-3 text-sm text-gray-900"
      onSubmit={(e) => {
        e.preventDefault();
        if (body && !busy) onSave(body);
      }}
    >
      <fieldset className="space-y-2">
        <legend className="font-medium">
          {hadPack ? 'Was the old pack posted?' : 'Was anything posted?'}
        </legend>
        {(
          [
            ['not_posted', 'No, it was not posted'],
            ['posted', 'Yes, it was posted'],
          ] as const
        )
          .filter(([value]) => hadPack || value === 'not_posted')
          .map(([value, text]) => (
            <label key={value} className="flex items-center gap-2">
              <input
                type="radio"
                name="correction-hold-answer"
                checked={answer === value}
                onChange={() => setAnswer(value)}
              />
              {text}
            </label>
          ))}
      </fieldset>
      {takeBack && (
        <p className="text-amber-900">
          {postedLine(hold, (iso) => formatDate(iso, true))}
        </p>
      )}
      {answer === 'not_posted' && hadPack && (
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={copiesSetAside}
            onChange={(e) => setCopies(e.target.checked)}
            className="mt-0.5"
          />
          The law firm confirmed that every copy of the old pack is set aside
        </label>
      )}
      {answer === 'posted' && (
        <Field label="Pack version it posted" htmlFor="correction-hold-version">
          <input
            id="correction-hold-version"
            type="number"
            min={1}
            max={hold.downloadedVersion ?? undefined}
            value={postedVersion}
            onChange={(e) => setVersion(e.target.value)}
            className={inputClass}
          />
        </Field>
      )}
      <Field
        label={
          takeBack
            ? 'Why is it “not posted” now? Who at the law firm said so, and when?'
            : 'Who at the law firm answered, when and how?'
        }
        htmlFor="correction-hold-note"
      >
        <textarea
          id="correction-hold-note"
          rows={2}
          maxLength={5000}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className={inputClass}
        />
      </Field>
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={!body || busy}>
          {busy ? 'Saving…' : 'Save answer'}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
