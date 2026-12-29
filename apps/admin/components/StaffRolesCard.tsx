'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import {
  STAFF_ROLE_LABELS,
  getStaff,
  setStaffRole,
  type StaffMember,
  type StaffRole,
} from '@/lib/staff-api';
import {
  Button,
  ErrorText,
  Spinner,
  formatDate,
  inputClass,
} from '@/components/ui';

const QUERY_KEY = ['admin-staff'];

/** Settings → who may do what in the admin. Managers only. */
export function StaffRolesCard() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const staff = useQuery({ queryKey: QUERY_KEY, queryFn: getStaff });
  const save = useMutation({
    mutationFn: (v: { id: string; role: StaffRole }) =>
      setStaffRole(v.id, v.role),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });

  const setManager = (member: StaffMember) =>
    save.mutate({ id: member.id, role: 'manager' });

  const change = (member: StaffMember, role: StaffRole) => {
    const self = member.id === user?.id;
    if (
      window.confirm(
        self
          ? `Change your own role to ${STAFF_ROLE_LABELS[role]}? Only another manager can change it back.`
          : `Change ${member.name ?? member.email} to ${STAFF_ROLE_LABELS[role]}? It applies at once.`
      )
    )
      save.mutate({ id: member.id, role });
  };

  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">Staff roles</h2>
      <p className="mt-0.5 max-w-md text-xs text-gray-500">
        Managers can do everything. Case managers work on claims, letters and
        payments, without settings, partner data, financial exports, lifting
        payout holds or reassigning money. Callers only see the pension office
        calls.
      </p>
      <p className="mt-2 max-w-md text-xs text-gray-500">
        Do not use the caller role yet: the screen for callers is not built and
        comes in a later step. Until then a caller can sign in but not work
        here.
      </p>
      <p className="mt-2 max-w-md text-xs text-gray-500">
        Everyone without a set role counts as a manager, developer accounts
        included. Set Anna and Johannes as managers explicitly, then give the
        others their role.
      </p>
      {staff.isLoading ? (
        <Spinner />
      ) : staff.isError ? (
        <div className="mt-3">
          <ErrorText error={staff.error} fallback="Could not load the staff" />
        </div>
      ) : (
        <ul className="mt-3 divide-y divide-gray-100">
          {staff.data?.map((m) => (
            <li
              key={m.id}
              className="flex flex-wrap items-center justify-between gap-3 py-2"
            >
              <div className="min-w-0">
                <p className="truncate text-sm text-gray-900">
                  {m.name ?? m.email}
                  {m.id === user?.id ? ' (you)' : ''}
                </p>
                <p className="truncate text-xs text-gray-500">
                  {m.name ? `${m.email} · ` : ''}
                  {m.assigned
                    ? `Set ${formatDate(m.updatedAt, true)}${m.updatedByEmail ? ` by ${m.updatedByEmail}` : ''}`
                    : 'Default role, not set yet'}
                </p>
              </div>
              <div className="flex flex-none items-center gap-2">
                {!m.assigned && (
                  <Button
                    variant="secondary"
                    disabled={save.isPending}
                    onClick={() => setManager(m)}
                  >
                    Set as manager
                  </Button>
                )}
                <div className="w-44">
                  <select
                    aria-label={`Role of ${m.name ?? m.email}`}
                    className={inputClass}
                    value={m.role}
                    disabled={save.isPending}
                    onChange={(e) => change(m, e.target.value as StaffRole)}
                  >
                    {Object.entries(STAFF_ROLE_LABELS).map(([value, label]) => (
                      <option key={value} value={value}>
                        {value === 'caller'
                          ? `${label} (not usable yet)`
                          : label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {save.isError && (
        <div className="mt-3">
          <ErrorText error={save.error} fallback="Could not save the role" />
        </div>
      )}
    </section>
  );
}
