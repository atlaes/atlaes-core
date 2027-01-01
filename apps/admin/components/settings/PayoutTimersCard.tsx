'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type PayoutTimers,
  type PayoutTimersSetting,
} from '@/lib/ops-settings-api';
import {
  PRODUCT_LABEL,
  timerFields,
  timersBody,
  timersSummary,
  type PayoutProduct,
} from '@/lib/payout-timer-rules';
import { SettingChanged } from '@/components/settings/SettingChanged';
import { Button, ErrorText, Field, Spinner, inputClass } from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];

/** Settings → days of the payout e-mails and tasks, one service at a time. */
function PayoutTimersCard({ product }: { product: PayoutProduct }) {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const setting = settings.data?.find((s) => s.key === 'payout_timers');
  const current = (setting?.value as PayoutTimersSetting | undefined)?.[
    product
  ];
  const [draft, setDraft] = useState<PayoutTimers | null>(null);
  const [reminders, setReminders] = useState('');
  const save = useMutation({
    mutationFn: () =>
      saveOpsSetting('payout_timers', timersBody(product, draft!, reminders)),
    onSuccess: async () => {
      // The summary shows the new values as soon as the form closes.
      await queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      setDraft(null);
    },
  });
  const id = (key: string) => `${product}-${key}`;
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Payout reminders and checks ({PRODUCT_LABEL[product]})
      </h2>
      <p className="mt-0.5 text-xs text-gray-500">
        {product === 'gpr'
          ? 'Reminders to sign the payment instruction, the check that the money arrived, and the review of the decision. When a missing Bescheid or payment is chased is set under “Outstanding refund documents”.'
          : 'When the payout e-mails and staff tasks of company pensions fire.'}
      </p>
      {settings.isLoading ? (
        <Spinner />
      ) : settings.isError || !setting || !current ? (
        <div className="mt-3">
          <ErrorText
            error={settings.error}
            fallback="Could not load the settings"
          />
        </div>
      ) : !draft ? (
        <div className="mt-3 space-y-3">
          <ul className="space-y-0.5 text-sm text-gray-800">
            {timersSummary(product, current).map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
          <SettingChanged setting={setting} shared />
          <Button
            size="sm"
            onClick={() => {
              setDraft(structuredClone(current));
              setReminders(current.reminderDays.join(', '));
              save.reset();
            }}
          >
            Change
          </Button>
        </div>
      ) : (
        <form
          className="mt-4 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label="Signature reminders (calendar days)"
              htmlFor={id('reminders')}
              hint="After the invitation, separated by commas."
            >
              <input
                id={id('reminders')}
                value={reminders}
                onChange={(e) => setReminders(e.target.value)}
                className={inputClass}
              />
            </Field>
            {timerFields(product).map((f) => (
              <Field
                key={f.key}
                label={f.label}
                htmlFor={id(f.key)}
                hint={f.hint}
              >
                <input
                  id={id(f.key)}
                  type="number"
                  min={0}
                  value={draft[f.key]}
                  onChange={(e) =>
                    setDraft({ ...draft, [f.key]: Number(e.target.value) })
                  }
                  className={inputClass}
                />
              </Field>
            ))}
            <Field
              label="Direct payment arrival (working days)"
              htmlFor={id('direct')}
              hint="After the transfer. Empty: staff enter the date themselves."
            >
              <input
                id={id('direct')}
                type="number"
                min={0}
                value={draft.directArrivalWorkingDays ?? ''}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    directArrivalWorkingDays:
                      e.target.value === '' ? null : Number(e.target.value),
                  })
                }
                className={inputClass}
              />
            </Field>
          </div>
          {save.isError && (
            <ErrorText error={save.error} fallback="Could not save" />
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" disabled={save.isPending}>
              {save.isPending ? 'Saving…' : 'Save'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setDraft(null)}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}

export const GprPayoutTimersCard = () => <PayoutTimersCard product="gpr" />;
export const CompanyPensionPayoutTimersCard = () => (
  <PayoutTimersCard product="bav" />
);
