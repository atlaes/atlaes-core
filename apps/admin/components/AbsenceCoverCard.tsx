'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth, useCan } from '@/contexts/AuthContext';
import {
  coverCalls,
  endAbsence,
  getCover,
  saveAbsence,
  setUsualSubstitute,
  type Absence,
  type CoverPerson,
} from '@/lib/staff-cover-api';
import { describeAbsence, substitutesFor } from '@/lib/staff-cover-rules';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  inputClass,
  formatDate,
} from '@/components/ui';

const QUERY_KEY = ['staff-cover'];
const nameOf = (p: CoverPerson) => p.name ?? p.email;

/** Everything that shows who does a task. */
function useCoverChanged() {
  const queryClient = useQueryClient();
  return () => {
    for (const queryKey of [
      QUERY_KEY,
      ['staff-tasks'],
      ['staff-task-assignees'],
    ])
      queryClient.invalidateQueries({ queryKey });
  };
}

function PersonOptions({ people }: { people: CoverPerson[] }) {
  return people.map((p) => (
    <option key={p.id} value={p.id}>
      {nameOf(p)}
      {p.absent ? ` (away until ${formatDate(p.absent.until)})` : ''}
    </option>
  ));
}

/** Settings → who is away, who covers, and calls covered now. Managers. */
export function AbsenceCoverCard() {
  const manager = useCan()('tasks.manage');
  const cover = useQuery({
    queryKey: QUERY_KEY,
    queryFn: getCover,
    enabled: manager,
  });
  if (!manager) return null;
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Absence and cover (GPR tasks)
      </h2>
      <p className="mt-0.5 max-w-md text-xs text-gray-500">
        While someone is away, the substitute sees and does their open and new
        tasks, with the rights of their own role. The tasks keep their owner, so
        unfinished work is back when the cover ends. If nobody can cover, the
        managers see the work as unassigned.
      </p>
      {cover.isLoading ? (
        <Spinner />
      ) : !cover.data ? (
        <div className="mt-3">
          <ErrorText error={cover.error} fallback="Could not load the staff" />
        </div>
      ) : (
        <div className="mt-3 max-w-md space-y-5">
          <Absences {...cover.data} />
          <CallCover staff={cover.data.staff} />
          <UsualSubstitutes staff={cover.data.staff} />
        </div>
      )}
    </section>
  );
}

function Absences({
  staff,
  absences,
}: {
  staff: CoverPerson[];
  absences: Absence[];
}) {
  const changed = useCoverChanged();
  const [form, setForm] = useState<Absence | 'new' | null>(null);
  const end = useMutation({ mutationFn: endAbsence, onSuccess: changed });
  const confirmEnd = (a: Absence) => {
    const text = a.active
      ? 'End this cover now? Unfinished tasks go back to their owner.'
      : 'Cancel this planned absence?';
    if (window.confirm(text)) end.mutate(a.id);
  };
  return (
    <div className="space-y-3">
      <h3 className="text-sm font-medium text-gray-900">Away or planned</h3>
      {absences.length ? (
        <ul className="divide-y divide-gray-100">
          {absences.map((a) => {
            const { title, cover } = describeAbsence(a, staff, formatDate);
            return (
              <li
                key={a.id}
                className="flex flex-wrap items-start justify-between gap-2 py-2"
              >
                <div className="min-w-0">
                  <p className="text-sm text-gray-900">{title}</p>
                  <p className="text-xs text-gray-500">{cover}</p>
                </div>
                <div className="flex gap-1">
                  {a.scope === 'all' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setForm(a)}
                    >
                      Change
                    </Button>
                  )}
                  <Button
                    size="sm"
                    disabled={end.isPending}
                    onClick={() => confirmEnd(a)}
                  >
                    {a.active ? 'End now' : 'Cancel absence'}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm text-gray-500">Nobody is away.</p>
      )}
      {end.isError && (
        <ErrorText error={end.error} fallback="Could not end the cover" />
      )}
      {form ? (
        <AbsenceForm
          key={form === 'new' ? 'new' : form.id}
          absence={form === 'new' ? null : form}
          staff={staff}
          onClose={() => setForm(null)}
        />
      ) : (
        <Button size="sm" onClick={() => setForm('new')}>
          Add absence
        </Button>
      )}
    </div>
  );
}

function AbsenceForm({
  absence,
  staff,
  onClose,
}: {
  absence: Absence | null;
  staff: CoverPerson[];
  onClose: () => void;
}) {
  const changed = useCoverChanged();
  const [form, setForm] = useState({
    userId: absence?.userId ?? '',
    startsOn: absence?.startsOn ?? '',
    endsOn: absence?.endsOn ?? '',
    substituteId: absence?.substituteId ?? '',
  });
  const set = (patch: Partial<typeof form>) =>
    setForm((f) => ({ ...f, ...patch }));
  const person = staff.find((s) => s.id === form.userId);
  const usual = staff.find((s) => s.id === person?.usualSubstituteId);
  const save = useMutation({
    mutationFn: () =>
      saveAbsence(
        form.userId,
        {
          startsOn: form.startsOn,
          endsOn: form.endsOn,
          substituteId: form.substituteId || null,
        },
        absence?.id ?? null
      ),
    onSuccess: () => {
      changed();
      onClose();
    },
  });
  return (
    <form
      className="space-y-3 rounded-md border border-gray-200 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <Field label="Who is away" htmlFor="absence-person">
        <select
          id="absence-person"
          required
          disabled={!!absence}
          className={inputClass}
          value={form.userId}
          onChange={(e) => set({ userId: e.target.value, substituteId: '' })}
        >
          <option value="">Choose</option>
          <PersonOptions people={staff} />
        </select>
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="First day" htmlFor="absence-start">
          <input
            id="absence-start"
            type="date"
            required
            className={inputClass}
            value={form.startsOn}
            onChange={(e) => set({ startsOn: e.target.value })}
          />
        </Field>
        <Field label="Last day" htmlFor="absence-end">
          <input
            id="absence-end"
            type="date"
            required
            min={form.startsOn || undefined}
            className={inputClass}
            value={form.endsOn}
            onChange={(e) => set({ endsOn: e.target.value })}
          />
        </Field>
      </div>
      <Field label="Substitute" htmlFor="absence-substitute">
        <select
          id="absence-substitute"
          disabled={!person}
          className={inputClass}
          value={form.substituteId}
          onChange={(e) => set({ substituteId: e.target.value })}
        >
          <option value="">
            {usual
              ? `Usual: ${nameOf(usual)}`
              : 'Nobody (managers see the work)'}
          </option>
          <PersonOptions people={substitutesFor(person, staff)} />
        </select>
      </Field>
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save'}
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Back
        </Button>
      </div>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save the absence" />
      )}
    </form>
  );
}

function CallCover({ staff }: { staff: CoverPerson[] }) {
  const changed = useCoverChanged();
  const { user } = useAuth();
  const [userId, setUserId] = useState('');
  const [substituteId, setSubstituteId] = useState('');
  const start = useMutation({
    mutationFn: () => coverCalls(userId, substituteId || null),
    onSuccess: () => {
      setUserId('');
      setSubstituteId('');
      changed();
    },
  });
  return (
    <form
      className="space-y-3 border-t border-gray-100 pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        start.mutate();
      }}
    >
      <h3 className="text-sm font-medium text-gray-900">
        Cover someone’s calls now
      </h3>
      <p className="text-xs text-gray-500">
        Pension office call tasks only, open and new ones, until you end it
        above. The pension office list under Follow-ups is open to all case
        staff anyway.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Whose calls" htmlFor="call-cover-person">
          <select
            id="call-cover-person"
            required
            className={inputClass}
            value={userId}
            onChange={(e) => {
              setUserId(e.target.value);
              setSubstituteId('');
            }}
          >
            <option value="">Choose</option>
            <PersonOptions people={staff.filter((s) => s.id !== user?.id)} />
          </select>
        </Field>
        <Field label="Who covers" htmlFor="call-cover-substitute">
          <select
            id="call-cover-substitute"
            className={inputClass}
            value={substituteId}
            onChange={(e) => setSubstituteId(e.target.value)}
          >
            <option value="">I do</option>
            <PersonOptions
              people={staff.filter((s) => s.id !== user?.id && s.id !== userId)}
            />
          </select>
        </Field>
      </div>
      <Button type="submit" disabled={start.isPending}>
        {start.isPending ? 'Starting…' : 'Cover the calls now'}
      </Button>
      {start.isError && (
        <ErrorText error={start.error} fallback="Could not start the cover" />
      )}
    </form>
  );
}

function UsualSubstitutes({ staff }: { staff: CoverPerson[] }) {
  const changed = useCoverChanged();
  const save = useMutation({
    mutationFn: (v: { userId: string; substituteId: string | null }) =>
      setUsualSubstitute(v.userId, v.substituteId),
    onSuccess: changed,
  });
  return (
    <div className="space-y-3 border-t border-gray-100 pt-4">
      <h3 className="text-sm font-medium text-gray-900">Usual substitutes</h3>
      <p className="text-xs text-gray-500">
        Used when an absence names nobody. If the substitute is away too, their
        own substitute takes over.
      </p>
      {staff.map((p) => {
        const people = substitutesFor(p, staff);
        const current = p.usualSubstituteId;
        return (
          <Field key={p.id} label={nameOf(p)} htmlFor={`substitute-${p.id}`}>
            <select
              id={`substitute-${p.id}`}
              className={inputClass}
              value={current ?? ''}
              disabled={save.isPending}
              onChange={(e) =>
                save.mutate({
                  userId: p.id,
                  substituteId: e.target.value || null,
                })
              }
            >
              <option value="">Nobody</option>
              {current && !people.some((x) => x.id === current) && (
                <option value={current}>No longer able to cover</option>
              )}
              <PersonOptions people={people} />
            </select>
            {save.isSuccess && save.variables.userId === p.id && (
              <span
                role="status"
                className="mt-1 block text-xs text-emerald-700"
              >
                Saved
              </span>
            )}
          </Field>
        );
      })}
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </div>
  );
}
