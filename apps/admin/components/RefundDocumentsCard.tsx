'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type RefundDocumentsSetting,
} from '@/lib/ops-settings-api';
import { getTaskAssignees } from '@/lib/staff-tasks-api';
import { Button, ErrorText, Field, Spinner, inputClass } from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];
const ROWS = [
  ['missingDecision', 'Payment is here, Bescheid missing'],
  ['missingPayment', 'Bescheid is here, payment missing'],
] as const;
const PEOPLE = [
  ['first', 'Escalated task goes to'],
  ['second', 'If that person already has it, to'],
] as const;

/**
 * Settings → Outstanding refund documents. When staff are asked to chase a
 * missing Bescheid or payment of a GPR case, and who hears of it when that
 * does not help.
 */
export function RefundDocumentsCard() {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const value = settings.data?.find((s) => s.key === 'refund_documents')
    ?.value as RefundDocumentsSetting | undefined;
  const people = useQuery({
    queryKey: ['staff-task-assignees', 'payout_alert'],
    queryFn: () => getTaskAssignees('payout_alert'),
  });
  const nameOf = (id: string | null) => {
    const p = people.data?.find((x) => x.id === id);
    return !id ? 'nobody' : p ? (p.name ?? p.email) : 'no longer available';
  };
  const [draft, setDraft] = useState<RefundDocumentsSetting | null>(null);
  const [lead, setLead] = useState({ name: '', email: '' });
  const save = useMutation({
    mutationFn: () =>
      saveOpsSetting('refund_documents', {
        ...draft!,
        teamLead: lead.name.trim() || lead.email.trim() ? lead : null,
      }),
    onSuccess: () => {
      setDraft(null);
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Outstanding refund documents (GPR)
      </h2>
      <p className="mt-0.5 text-xs text-gray-500">
        Working days after the first item arrived. The case owner gets a task on
        the alert day. On the escalation day the same task becomes urgent and
        goes to the person chosen here, who gets one e-mail; without a person
        the team lead gets it.
      </p>
      {settings.isLoading ? (
        <Spinner />
      ) : settings.isError || !value ? (
        <div className="mt-3">
          <ErrorText
            error={settings.error}
            fallback="Could not load the settings"
          />
        </div>
      ) : !draft ? (
        <div className="mt-3 space-y-2 text-sm text-gray-800">
          {ROWS.map(([key, label]) => (
            <p key={key}>
              {label}: alert on day {value[key].alertDay}, escalate on day{' '}
              {value[key].escalateDay}
            </p>
          ))}
          <p>
            Team lead:{' '}
            {value.teamLead
              ? `${value.teamLead.name} (${value.teamLead.email})`
              : 'not set, escalations go to the ops mailbox'}
          </p>
          {PEOPLE.map(([key, label]) => (
            <p key={key}>
              {label}: {nameOf(value.escalateTo[key])}
            </p>
          ))}
          <Button
            size="sm"
            onClick={() => {
              setDraft(structuredClone(value));
              setLead(value.teamLead ?? { name: '', email: '' });
              save.reset();
            }}
          >
            Change
          </Button>
        </div>
      ) : (
        <form
          className="mt-3 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          {ROWS.map(([key, label]) => (
            <fieldset key={key}>
              <legend className="text-sm font-medium text-gray-900">
                {label}
              </legend>
              <div className="mt-1 grid max-w-sm grid-cols-2 gap-3">
                {(
                  [
                    ['alertDay', 'Alert on day'],
                    ['escalateDay', 'Escalate on day'],
                  ] as const
                ).map(([field, text]) => (
                  <Field key={field} label={text}>
                    <input
                      type="number"
                      required
                      min={field === 'alertDay' ? 1 : draft[key].alertDay + 1}
                      max={field === 'alertDay' ? 60 : 90}
                      value={draft[key][field] || ''}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          [key]: {
                            ...draft[key],
                            [field]: Number(e.target.value),
                          },
                        })
                      }
                      className={inputClass}
                    />
                  </Field>
                ))}
              </div>
            </fieldset>
          ))}
          <div className="grid max-w-lg grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Team lead">
              <input
                value={lead.name}
                required={!!lead.email.trim()}
                maxLength={100}
                onChange={(e) => setLead({ ...lead, name: e.target.value })}
                className={inputClass}
              />
            </Field>
            <Field label="Team lead e-mail">
              <input
                type="email"
                value={lead.email}
                required={!!lead.name.trim()}
                maxLength={255}
                onChange={(e) => setLead({ ...lead, email: e.target.value })}
                className={inputClass}
              />
            </Field>
          </div>
          <div className="grid max-w-lg grid-cols-1 gap-3 sm:grid-cols-2">
            {PEOPLE.map(([key, label]) => {
              const current = draft.escalateTo[key];
              return (
                <Field key={key} label={label} htmlFor={`escalate-${key}`}>
                  <select
                    id={`escalate-${key}`}
                    className={inputClass}
                    value={current ?? ''}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        escalateTo: {
                          ...draft.escalateTo,
                          [key]: e.target.value || null,
                        },
                      })
                    }
                  >
                    <option value="">Nobody (the owner stays)</option>
                    {current && !people.data?.some((p) => p.id === current) && (
                      <option value={current}>{nameOf(current)}</option>
                    )}
                    {people.data?.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name ?? p.email}
                      </option>
                    ))}
                  </select>
                </Field>
              );
            })}
          </div>
          {people.isError && (
            <ErrorText
              error={people.error}
              fallback="Could not load the staff"
            />
          )}
          {save.isError && (
            <ErrorText error={save.error} fallback="Could not save" />
          )}
          <div className="flex gap-2">
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={save.isPending}
            >
              {save.isPending ? 'Saving…' : 'Save'}
            </Button>
            <Button size="sm" type="button" onClick={() => setDraft(null)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
