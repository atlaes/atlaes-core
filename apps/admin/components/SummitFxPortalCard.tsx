'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import {
  getOpsSettings,
  saveOpsSetting,
  type OpsSetting,
  type SummitFxPortalSetting,
} from '@/lib/ops-settings-api';
import {
  getOperators,
  inviteOperator,
  type PortalOperator,
  removeOperator,
  resetAuthenticator,
  sendInvitationAgain,
} from '@/lib/summitfx-portal-api';
import { invitationNotice } from '@/lib/summitfx-portal-rules';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  formatDate,
  inputClass,
} from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];
const OPERATORS_KEY = ['admin-summitfx-operators'];

/** Settings → payment portal of the SummitFX operator. */
export function SummitFxPortalCard() {
  const manager = useCan()('staff.manage');
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const setting = settings.data?.find((s) => s.key === 'summitfx_portal');
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        SummitFX payment portal (GPR)
      </h2>
      <p className="mt-1 text-xs text-gray-500">
        SummitFX&apos;s operator sets up recipients, records bookings and
        confirms each dispatch there. While it is on, a dispatch is recorded
        only there, not on the claim page.
      </p>
      {settings.isLoading ? (
        <Spinner />
      ) : settings.isError || !setting ? (
        <div className="mt-3">
          <ErrorText
            error={settings.error}
            fallback="Could not load the settings"
          />
        </div>
      ) : (
        <div className="mt-4 divide-y divide-gray-100">
          <PortalForm key={`p${setting.updatedAt}`} setting={setting} />
          {manager && <Operators />}
        </div>
      )}
    </section>
  );
}

function PortalForm({ setting }: { setting: OpsSetting }) {
  const queryClient = useQueryClient();
  const current = setting.value as SummitFxPortalSetting;
  const [form, setForm] = useState({
    ...current,
    historyDays: String(current.historyDays),
  });
  const value: SummitFxPortalSetting = {
    ...form,
    historyDays: Number(form.historyDays),
  };
  const valid =
    Number.isInteger(value.historyDays) &&
    value.historyDays >= 1 &&
    value.historyDays <= 365;
  const changed =
    value.enabled !== current.enabled ||
    value.historyDays !== current.historyDays ||
    value.personalDetails !== current.personalDetails;
  const save = useMutation({
    mutationFn: () => saveOpsSetting('summitfx_portal', value),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
  return (
    <form
      className="space-y-3 pb-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save.mutate();
      }}
    >
      <label className="flex items-start gap-2 text-sm text-gray-800">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={form.enabled}
          onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
        />
        Portal is on
      </label>
      <label className="flex items-start gap-2 text-sm text-gray-800">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={form.personalDetails}
          onChange={(e) =>
            setForm({ ...form, personalDetails: e.target.checked })
          }
        />
        Show the client&apos;s date of birth and home address with the bank
        details (only if SummitFX needs them)
      </label>
      <Field
        label="Operator sees sent payments for (calendar days)"
        htmlFor="portal-history-days"
        hint="Counted from the day the payment was sent. The bank details are masked as soon as it is sent."
      >
        <input
          id="portal-history-days"
          type="number"
          min={1}
          max={365}
          className={inputClass}
          value={form.historyDays}
          onChange={(e) => setForm({ ...form, historyDays: e.target.value })}
        />
      </Field>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
      <p className="text-xs text-gray-500">
        {setting.updatedAt
          ? `Changed ${formatDate(setting.updatedAt, true)}${setting.updatedByEmail ? ` by ${setting.updatedByEmail}` : ''}`
          : 'Default, not changed yet'}
      </p>
      <Button
        type="submit"
        size="sm"
        disabled={!changed || !valid || save.isPending}
      >
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>
    </form>
  );
}

const EMPTY = { email: '', firstName: '', lastName: '' };

function Operators() {
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: OPERATORS_KEY, queryFn: getOperators });
  const [form, setForm] = useState(EMPTY);
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: OPERATORS_KEY });
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(
    null
  );
  const invite = useMutation({
    mutationFn: () => inviteOperator(form),
    onMutate: () => setNotice(null),
    onSuccess: ({ mailSent }) => {
      setNotice(invitationNotice(form.email, mailSent));
      setForm(EMPTY);
      refresh();
    },
  });
  const again = useMutation({
    mutationFn: (o: PortalOperator) => sendInvitationAgain(o.id),
    onMutate: () => setNotice(null),
    onSuccess: ({ mailSent }, o) => {
      setNotice(invitationNotice(o.email, mailSent));
      refresh();
    },
  });
  const reset = useMutation({
    mutationFn: (o: PortalOperator) => resetAuthenticator(o.id),
    onMutate: () => setNotice(null),
    onSuccess: (_, o) =>
      setNotice({
        ok: true,
        text: `${o.name} is signed out and sets up a new authenticator app at the next sign-in.`,
      }),
  });
  const remove = useMutation({
    mutationFn: removeOperator,
    onSuccess: refresh,
  });
  const active = (list.data ?? []).filter((o) => o.active);
  return (
    <div className="space-y-3 pt-4">
      <h3 className="text-sm font-medium text-gray-900">Operators</h3>
      {list.isError ? (
        <ErrorText error={list.error} fallback="Could not load the operators" />
      ) : active.length === 0 ? (
        <p className="text-sm text-gray-500">
          {list.isLoading ? 'Loading…' : 'Nobody has access yet.'}
        </p>
      ) : (
        <ul className="divide-y divide-gray-100 text-sm">
          {active.map((o) => (
            <li
              key={o.id}
              className="flex flex-wrap items-center justify-between gap-2 py-2"
            >
              <span className="min-w-0 break-words">
                {o.name}
                <span className="block text-xs text-gray-500">
                  {o.email} · invited {formatDate(o.invitedAt)}
                </span>
              </span>
              <span className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={again.isPending}
                  onClick={() => again.mutate(o)}
                >
                  Send invitation again
                </Button>
                <Button
                  size="sm"
                  disabled={reset.isPending}
                  onClick={() => {
                    if (
                      window.confirm(
                        `Reset the authenticator of ${o.name}? Make sure the request really comes from them. They are signed out at once.`
                      )
                    )
                      reset.mutate(o);
                  }}
                >
                  Reset authenticator
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  disabled={remove.isPending}
                  onClick={() => {
                    if (
                      window.confirm(
                        `Remove the access of ${o.name}? They are signed out at once.`
                      )
                    )
                      remove.mutate(o.id);
                  }}
                >
                  Remove
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {notice && (
        <p
          role={notice.ok ? 'status' : 'alert'}
          className={`rounded-md p-3 text-sm ${
            notice.ok ? 'bg-green-50 text-green-900' : 'bg-red-50 text-red-800'
          }`}
        >
          {notice.text}
        </p>
      )}
      {again.isError && (
        <ErrorText error={again.error} fallback="Could not send it again" />
      )}
      {reset.isError && (
        <ErrorText error={reset.error} fallback="Could not reset" />
      )}
      {remove.isError && (
        <ErrorText error={remove.error} fallback="Could not remove" />
      )}
      <form
        className="grid gap-3 sm:grid-cols-3"
        onSubmit={(e) => {
          e.preventDefault();
          invite.mutate();
        }}
      >
        {(
          [
            ['firstName', 'First name', 'text'],
            ['lastName', 'Last name', 'text'],
            ['email', 'E-mail', 'email'],
          ] as const
        ).map(([key, label, type]) => (
          <Field key={key} label={label} htmlFor={`operator-${key}`}>
            <input
              id={`operator-${key}`}
              type={type}
              required
              maxLength={200}
              autoComplete="off"
              className={inputClass}
              value={form[key]}
              onChange={(e) => setForm({ ...form, [key]: e.target.value })}
            />
          </Field>
        ))}
        <div className="sm:col-span-3">
          <Button type="submit" size="sm" disabled={invite.isPending}>
            {invite.isPending ? 'Sending…' : 'Invite operator'}
          </Button>
          <p className="mt-1 text-xs text-gray-500">
            Sends an e-mail with a sign-in link. At the first sign-in they set
            up an authenticator app.
          </p>
        </div>
      </form>
      {invite.isError && (
        <ErrorText error={invite.error} fallback="Could not invite" />
      )}
    </div>
  );
}
