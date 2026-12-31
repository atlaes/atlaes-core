'use client';

import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import {
  callCaseKey,
  caseDatesKey,
  getCallSuggestion,
  logCall,
  type CallCase,
} from '@/lib/office-calls-api';
import {
  clientUpdateOf,
  emptyForm,
  missing,
  nextDateOf,
  suggestClientUpdate,
  toInput,
  type CallForm as Form,
} from '@/lib/office-calls-rules';
import {
  Button,
  ErrorText,
  Field,
  formatDate,
  inputClass,
} from '@/components/ui';

const CLIENT_UPDATE = [
  ['now', 'Update the client now', 'The case manager gets a task and a draft.'],
  ['next', 'With the next update', 'Your sentence goes into that draft.'],
  ['none', 'No update needed', 'It stays in the history of the case.'],
] as const;

const newId = () => crypto.randomUUID();

/** The result of one call, saved once with the next follow-up. */
export function CallForm({
  data,
  itemKey,
  today,
  next,
  onSaved,
}: {
  data: CallCase;
  /** The call on the list this page was opened for. */
  itemKey: string | null;
  today: string;
  /** The next case at this office; null: none. */
  next: { clientName: string } | null;
  onSaved: (goOn: boolean) => void;
}) {
  const caseStaff = useCan()('cases.work');
  const queryClient = useQueryClient();
  const first =
    data.calls.find((c) => c.key === itemKey) ?? data.calls[0] ?? null;
  const [f, setForm] = useState<Form>(() => emptyForm(today, first?.key ?? ''));
  const set = (change: Partial<Form>) =>
    setForm((old) => ({ ...old, ...change }));
  // The same id until it is saved: sent twice, it counts once.
  const requestId = useRef(newId());

  const asked = {
    itemKey: f.itemKey || null,
    reached: f.reached === 'yes',
    contactDate: f.contactDate,
  };
  const suggestion = useQuery({
    queryKey: ['office-calls', 'suggestion', data.claimId, asked],
    queryFn: () => getCallSuggestion(data.claimId, asked),
    enabled: !!f.reached && !!f.contactDate,
  });
  const nextDate = nextDateOf(f, suggestion.data);
  const complaint = !!data.calls.find((c) => c.key === f.itemKey)?.complaint;
  const problem = missing(f, nextDate, complaint);
  const clientUpdate = clientUpdateOf(f, data);

  const save = useMutation({
    mutationFn: (_goOn: boolean) =>
      logCall(
        data.claimId,
        toInput(f, nextDate, requestId.current, clientUpdate)
      ),
    onSuccess: async (_result, goOn) => {
      // The next form starts with the calls that are open then.
      const fresh = queryClient.invalidateQueries({
        queryKey: callCaseKey(data.claimId),
      });
      if (!goOn) await fresh;
      queryClient.invalidateQueries({ queryKey: caseDatesKey(data.claimId) });
      queryClient.invalidateQueries({ queryKey: ['staff-tasks'] });
      onSaved(goOn);
    },
  });
  const reached = f.reached === 'yes';
  const waiting = save.isPending || (!!f.reached && suggestion.isFetching);

  if (!caseStaff && data.calls.length === 0)
    return (
      <p className="text-sm text-gray-500">
        No call is open on this case. It stays visible for a day after your
        call.
      </p>
    );
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(false);
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Which call">
          <select
            className={inputClass}
            value={f.itemKey}
            onChange={(e) =>
              set({
                itemKey: e.target.value,
                nextDate: null,
                noNextStep: false,
              })
            }
          >
            {data.calls.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label} ({formatDate(c.dueDate)})
              </option>
            ))}
            {caseStaff && <option value="">A call nobody had planned</option>}
          </select>
        </Field>
        <Field label="Date of the call">
          <input
            type="date"
            required
            max={today}
            className={inputClass}
            value={f.contactDate}
            onChange={(e) => set({ contactDate: e.target.value })}
          />
        </Field>
        <Field label="Channel">
          <select
            className={inputClass}
            value={f.channel}
            onChange={(e) =>
              set({ channel: e.target.value as Form['channel'] })
            }
          >
            <option value="phone">Phone</option>
            <option value="email">E-mail</option>
            <option value="written">Letter or fax</option>
          </select>
        </Field>
        <fieldset className="text-sm text-gray-700">
          <legend className="mb-1 text-xs font-medium uppercase tracking-wide text-gray-500">
            Did you reach somebody?
          </legend>
          <div className="flex gap-4 py-2">
            {(['yes', 'no'] as const).map((v) => (
              <label key={v} className="flex items-center gap-1.5">
                <input
                  type="radio"
                  name="reached"
                  checked={f.reached === v}
                  onChange={() => set({ reached: v })}
                />
                {v === 'yes' ? 'Yes' : 'No'}
              </label>
            ))}
          </div>
        </fieldset>
      </div>

      <Field
        label="What happened"
        hint="A short note in English. Only the team reads it."
      >
        <textarea
          className={inputClass}
          rows={3}
          maxLength={5000}
          value={f.outcome}
          onChange={(e) => set({ outcome: e.target.value })}
        />
      </Field>

      {reached && (
        <>
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input
              type="checkbox"
              checked={f.uncertain}
              onChange={(e) => set({ uncertain: e.target.checked })}
            />
            This is an estimate or not certain
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Who you spoke to">
              <input
                className={inputClass}
                maxLength={200}
                value={f.personReached}
                onChange={(e) => set({ personReached: e.target.value })}
              />
            </Field>
            <Field label="The case is at another office now">
              <input
                className={inputClass}
                maxLength={255}
                placeholder="Name of the new office"
                value={f.newOffice}
                onChange={(e) => set({ newOffice: e.target.value })}
              />
            </Field>
          </div>
          <Field
            label="For the client update"
            hint="One sentence the case manager can use. The client does not see it until the case manager sends an update with it."
          >
            <input
              className={inputClass}
              maxLength={2000}
              value={f.clientNote}
              onChange={(e) => set({ clientNote: e.target.value })}
            />
          </Field>
          <details className="text-sm">
            <summary className="cursor-pointer text-gray-600">
              Named clerk or direct line for this case
            </summary>
            <div className="mt-2 grid gap-4 sm:grid-cols-3">
              {(
                [
                  ['name', 'Name'],
                  ['directLine', 'Direct line'],
                  ['extension', 'Extension'],
                ] as const
              ).map(([key, label]) => (
                <Field key={key} label={label}>
                  <input
                    className={inputClass}
                    maxLength={key === 'extension' ? 20 : 60}
                    value={f.contact[key]}
                    onChange={(e) =>
                      set({ contact: { ...f.contact, [key]: e.target.value } })
                    }
                  />
                </Field>
              ))}
            </div>
          </details>
          {data.history.length > 0 && (
            <Field
              label="Corrects an earlier entry"
              hint="The earlier entry stays in the history."
            >
              <select
                className={inputClass}
                value={f.correctsContactId}
                onChange={(e) => set({ correctsContactId: e.target.value })}
              >
                <option value="">No</option>
                {data.history.map((h) => (
                  <option key={h.id} value={h.id}>
                    {formatDate(h.date)}: {h.outcome.slice(0, 80)}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </>
      )}

      {complaint && reached && (
        <label className="flex items-center gap-2 border-t border-gray-200 pt-3 text-sm text-gray-700">
          <input
            type="checkbox"
            checked={f.noNextStep}
            onChange={(e) => set({ noNextStep: e.target.checked })}
          />
          The office named no next step: a manager decides what follows
        </label>
      )}
      {f.reached && !(reached && f.noNextStep) && (
        <div className="border-t border-gray-200 pt-3">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Next follow-up">
              <input
                type="date"
                min={today}
                className={inputClass}
                value={nextDate}
                onChange={(e) => set({ nextDate: e.target.value })}
              />
            </Field>
            <Field label="Time (Berlin)">
              <input
                type="time"
                className={inputClass}
                value={f.nextTime}
                onChange={(e) => set({ nextTime: e.target.value })}
              />
            </Field>
            <Field label="Why then">
              <input
                className={inputClass}
                maxLength={2000}
                value={f.nextReason}
                onChange={(e) => set({ nextReason: e.target.value })}
              />
            </Field>
          </div>
          <label className="mt-2 flex items-center gap-2 text-sm text-gray-700">
            <input
              type="checkbox"
              checked={f.nextAgreed}
              onChange={(e) => set({ nextAgreed: e.target.checked })}
            />
            Agreed with the pension office
          </label>
          <p className="mt-1 text-xs text-gray-500" role="status">
            {suggestion.isError
              ? 'No date could be suggested. Choose one yourself.'
              : suggestion.data
                ? `Suggested: ${
                    suggestion.data.dueDate
                      ? `${formatDate(suggestion.data.dueDate)}. `
                      : ''
                  }${suggestion.data.reason}. You can choose an earlier or later date.`
                : 'Looking for a date…'}
          </p>
          {!reached && suggestion.data?.kind === 'letter' && (
            <label className="mt-2 flex items-center gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                checked={f.askForLetter}
                onChange={(e) => set({ askForLetter: e.target.checked })}
              />
              Ask the case manager to decide on a letter to the office
            </label>
          )}
        </div>
      )}

      {reached && clientUpdate && (
        <fieldset className="border-t border-gray-200 pt-3 text-sm text-gray-700">
          <legend className="float-left mb-1 w-full text-xs font-medium uppercase tracking-wide text-gray-500">
            What the client is told
          </legend>
          <div className="clear-both space-y-1">
            {CLIENT_UPDATE.map(([value, label, hint]) => (
              <label key={value} className="flex items-baseline gap-2">
                <input
                  type="radio"
                  name="client-update"
                  checked={clientUpdate === value}
                  onChange={() => set({ clientUpdate: value })}
                />
                <span>
                  {label}
                  <span className="ml-2 text-xs text-gray-500">{hint}</span>
                </span>
              </label>
            ))}
          </div>
          <p className="mt-1 text-xs text-gray-500">
            Suggested for: {suggestClientUpdate(f, data.history).reason}.
            Nothing is sent from here, and the date promised to the client
            stays.
          </p>
        </fieldset>
      )}

      {f.reached && (
        <div className="border-t border-gray-200 pt-3">
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input
              type="checkbox"
              checked={f.clientTask}
              onChange={(e) => set({ clientTask: e.target.checked })}
            />
            Client service has to do something
          </label>
          {f.clientTask && (
            <div className="mt-2 grid gap-4 sm:grid-cols-[2fr_1fr]">
              <Field label="What and why">
                <input
                  className={inputClass}
                  maxLength={200}
                  value={f.clientReason}
                  onChange={(e) => set({ clientReason: e.target.value })}
                />
              </Field>
              <Field label="Until">
                <input
                  type="date"
                  min={today}
                  className={inputClass}
                  value={f.clientDue}
                  onChange={(e) => set({ clientDue: e.target.value })}
                />
              </Field>
              <label className="flex items-center gap-2 text-sm text-gray-700">
                <input
                  type="checkbox"
                  checked={f.clientUrgent}
                  onChange={(e) => set({ clientUrgent: e.target.checked })}
                />
                Urgent
              </label>
            </div>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          variant={next ? 'secondary' : 'primary'}
          disabled={!!problem || waiting}
        >
          {save.isPending ? 'Saving…' : 'Save'}
        </Button>
        {next && (
          <Button
            type="button"
            variant="primary"
            disabled={!!problem || waiting}
            onClick={() => save.mutate(true)}
          >
            Save and next: {next.clientName}
          </Button>
        )}
        {problem && f.reached && (
          <span className="text-xs text-gray-500">{problem}</span>
        )}
      </div>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save the call" />
      )}
    </form>
  );
}
