'use client';

import { useState } from 'react';
import Link from 'next/link';
import { settingsHref } from '@/lib/settings-groups';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserPlus } from 'lucide-react';
import {
  getLawFirmMembers,
  getLawFirms,
  inviteLawFirmMember,
  removeLawFirmMember,
  setLawFirmMemberRights,
} from '@/lib/admin-api';
import type { LawFirmRight, LawFirmRights } from '@/lib/law-firm-api';
import {
  Button,
  EmptyState,
  ErrorText,
  Field,
  PageHeader,
  Spinner,
  StatusDot,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
  formatDate,
  inputClass,
} from '@/components/ui';
import { ManagerOnlyPage } from '@/components/ManagerOnly';

const RIGHTS: { key: LawFirmRight; label: string }[] = [
  { key: 'filing', label: 'Filing' },
  { key: 'letters', label: 'Letters' },
  { key: 'statements', label: 'Statements' },
  { key: 'payouts', label: 'Payouts' },
];
const INVITE_RIGHTS = { filing: true, letters: true, statements: true };

export default function LawFirmsPage() {
  return (
    <ManagerOnlyPage
      capability="law_firm_members.manage"
      title="Law firms"
      message="Only managers can manage the law firm accounts"
    >
      <LawFirmsContent />
    </ManagerOnlyPage>
  );
}

function LawFirmsContent() {
  const queryClient = useQueryClient();
  const [selectedFirmId, setSelectedFirmId] = useState<string | null>(null);
  const [form, setForm] = useState({
    email: '',
    firstName: '',
    lastName: '',
    role: 'member' as 'member' | 'firm_admin',
    rights: INVITE_RIGHTS,
  });
  const [notice, setNotice] = useState<{ email: string; magicLinkUrl?: string } | null>(null);

  const firmsQuery = useQuery({ queryKey: ['admin-law-firms'], queryFn: getLawFirms });
  const firmId = selectedFirmId ?? firmsQuery.data?.[0]?.id ?? null;
  const membersQuery = useQuery({
    queryKey: ['admin-law-firm-members', firmId],
    queryFn: () => getLawFirmMembers(firmId!),
    enabled: !!firmId,
  });

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ['admin-law-firm-members', firmId] });

  const inviteMutation = useMutation({
    mutationFn: (input: typeof form) => inviteLawFirmMember(firmId!, input),
    onSuccess: (member) => {
      setNotice({ email: member.email, magicLinkUrl: member.magicLinkUrl });
      setForm({ email: '', firstName: '', lastName: '', role: 'member', rights: INVITE_RIGHTS });
      refresh();
    },
  });

  const resendMutation = useMutation({
    mutationFn: (m: { email: string; firstName: string | null; lastName: string | null; role: 'member' | 'firm_admin' }) =>
      inviteLawFirmMember(firmId!, {
        email: m.email,
        firstName: m.firstName || 'Portal',
        lastName: m.lastName || 'User',
        role: m.role,
      }),
    onSuccess: (member) => {
      setNotice({ email: member.email, magicLinkUrl: member.magicLinkUrl });
      refresh();
    },
  });

  const removeMutation = useMutation({
    mutationFn: (memberId: string) => removeLawFirmMember(firmId!, memberId),
    onSuccess: refresh,
  });

  const rightsMutation = useMutation({
    mutationFn: (v: { memberId: string; rights: Partial<LawFirmRights> }) =>
      setLawFirmMemberRights(firmId!, v.memberId, v.rights),
    onSettled: refresh,
  });

  const firm = membersQuery.data?.firm;
  const members = membersQuery.data?.members ?? [];
  const active = members.filter((m) => m.active);
  const removed = members.filter((m) => !m.active);

  return (
    <div>
      <PageHeader
        title="Law firms"
        subtitle="Partner firms that receive routed claims. Portal accounts are created here, by invitation only."
        actions={
          firmsQuery.data && firmsQuery.data.length > 1 ? (
            <select
              id="firm-select"
              value={firmId ?? ''}
              onChange={(e) => setSelectedFirmId(e.target.value)}
              className={`${inputClass} w-auto`}
            >
              {firmsQuery.data.map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </select>
          ) : null
        }
      />
      <p className="-mt-3 mb-5 flex gap-4 text-sm">
        <Link href={settingsHref('law-firms')} className="text-blue-600 underline">Back to Settings</Link>
        <Link href="/portal" className="text-blue-600 underline">Open the law firm portal</Link>
      </p>

      {firmsQuery.isLoading ? (
        <Spinner full />
      ) : (
        <div className="grid gap-8 lg:grid-cols-[1fr_320px]">
          <div>
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">
              Portal users
            </h2>
            {membersQuery.isLoading ? (
              <Spinner />
            ) : membersQuery.isError || firmsQuery.isError ? (
              <ErrorText error={membersQuery.error ?? firmsQuery.error} fallback="Could not load the portal users" />
            ) : active.length === 0 ? (
              <div className="border-t border-gray-200">
                <EmptyState title="No portal users yet" hint="Invite a named person at the firm with the form." />
              </div>
            ) : (
              <Table minWidth={760}>
                <TableHead>
                  <Th>Name</Th>
                  <Th>Role</Th>
                  <Th>Rights</Th>
                  <Th>Access</Th>
                  <Th>Invited</Th>
                  <Th align="right"></Th>
                </TableHead>
                <TableBody>
                  {active.map((m) => {
                    const signedIn = !!m.firstSignInAt;
                    return (
                      <tr key={m.id}>
                        <Td>
                          <div className="text-gray-900">
                            {[m.firstName, m.lastName].filter(Boolean).join(' ') || '—'}
                          </div>
                          <div className="text-xs text-gray-500">{m.email}</div>
                        </Td>
                        <Td className="text-gray-700">{m.role === 'firm_admin' ? 'Firm admin' : 'Member'}</Td>
                        <Td>
                          <div className="flex flex-col gap-1">
                            {RIGHTS.map((r) => (
                              <label key={r.key} className="flex items-center gap-2 text-sm text-gray-700">
                                <input
                                  type="checkbox"
                                  checked={!!m.rights?.[r.key]}
                                  disabled={rightsMutation.isPending}
                                  onChange={(e) => {
                                    const on = e.target.checked;
                                    if (
                                      r.key === 'payouts' &&
                                      !window.confirm(
                                        on
                                          ? `Give ${m.email} access to the payouts, including bank data?`
                                          : `Take the payout access away from ${m.email}?`
                                      )
                                    ) {
                                      return;
                                    }
                                    rightsMutation.mutate({ memberId: m.id, rights: { [r.key]: on } });
                                  }}
                                />
                                {r.label}
                              </label>
                            ))}
                          </div>
                        </Td>
                        <Td>
                          {signedIn ? (
                            <StatusDot tone="good">Signed in {formatDate(m.firstSignInAt)}</StatusDot>
                          ) : (
                            <StatusDot tone="wait">Invited, not signed in yet</StatusDot>
                          )}
                        </Td>
                        <Td className="tabular-nums text-gray-600">{formatDate(m.createdAt)}</Td>
                        <Td align="right">
                          <div className="flex justify-end gap-1">
                            {!signedIn && (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={resendMutation.isPending}
                                onClick={() => resendMutation.mutate(m)}
                              >
                                Resend invitation
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="danger"
                              onClick={() => {
                                if (window.confirm(`Remove ${m.email} from the portal?`)) {
                                  removeMutation.mutate(m.id);
                                }
                              }}
                            >
                              Remove
                            </Button>
                          </div>
                        </Td>
                      </tr>
                    );
                  })}
                </TableBody>
              </Table>
            )}
            <p className="mt-3 text-xs text-gray-500">
              Changes apply at once, also to a session that is already open. Only one person at the firm should have
              the payout right; it cannot be given to a second one.
            </p>
            {removed.length > 0 && (
              <p className="mt-3 text-xs text-gray-400">
                Removed: {removed.map((m) => m.email).join(', ')}
              </p>
            )}
            {notice && (
              <div className="mt-4 rounded-md bg-brand-light px-3 py-2 text-sm text-brand-dark">
                Invitation sent to <strong>{notice.email}</strong>. The email carries a sign-in link that opens the portal.
                {notice.magicLinkUrl && (
                  <p className="mt-1 break-all text-xs text-gray-600">Dev link: {notice.magicLinkUrl}</p>
                )}
              </div>
            )}
            {(resendMutation.isError || removeMutation.isError || rightsMutation.isError) && (
              <div className="mt-2">
                <ErrorText error={rightsMutation.error ?? resendMutation.error ?? removeMutation.error} fallback="Action failed" />
              </div>
            )}
          </div>

          <aside className="space-y-6">
            {firm && (
              <div className="rounded-lg border border-gray-200 bg-white p-4">
                <h3 className="text-sm font-semibold text-brand-dark">{firm.name}</h3>
                <p className="mt-1 text-sm text-gray-600">
                  {[firm.street, [firm.postalCode, firm.city].filter(Boolean).join(' ')].filter(Boolean).join(', ') || 'No address on file'}
                </p>
                <p className="mt-1 text-xs text-gray-500">
                  {firm.notificationEmail || firm.contactEmail
                    ? `E-mail on file: ${firm.notificationEmail ?? firm.contactEmail}. `
                    : ''}
                  The platform does not e-mail the firm on its own. Case
                  notices and deadline alerts go to the internal team; an
                  admin contacts the firm.
                </p>
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (firmId) inviteMutation.mutate(form);
              }}
              className="rounded-lg border border-gray-200 bg-white p-4"
            >
              <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-brand-dark">
                <UserPlus className="h-4 w-4" />
                Invite a person at the firm
              </h3>
              <div className="space-y-3">
                <Field label="Email" htmlFor="invite-email">
                  <input
                    id="invite-email"
                    type="email"
                    required
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                    className={inputClass}
                  />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="First name" htmlFor="invite-first">
                    <input
                      id="invite-first"
                      required
                      value={form.firstName}
                      onChange={(e) => setForm({ ...form, firstName: e.target.value })}
                      className={inputClass}
                    />
                  </Field>
                  <Field label="Last name" htmlFor="invite-last">
                    <input
                      id="invite-last"
                      required
                      value={form.lastName}
                      onChange={(e) => setForm({ ...form, lastName: e.target.value })}
                      className={inputClass}
                    />
                  </Field>
                </div>
                <Field label="Role" htmlFor="invite-role">
                  <select
                    id="invite-role"
                    value={form.role}
                    onChange={(e) => setForm({ ...form, role: e.target.value as 'member' | 'firm_admin' })}
                    className={inputClass}
                  >
                    <option value="member">Member</option>
                    <option value="firm_admin">Firm admin</option>
                  </select>
                </Field>
                <fieldset>
                  <legend className="mb-1 text-sm font-medium text-gray-700">Rights</legend>
                  {RIGHTS.map((r) =>
                    r.key === 'payouts' ? null : (
                      <label key={r.key} className="flex items-center gap-2 text-sm text-gray-700">
                        <input
                          type="checkbox"
                          checked={form.rights[r.key]}
                          onChange={(e) =>
                            setForm({ ...form, rights: { ...form.rights, [r.key]: e.target.checked } })
                          }
                        />
                        {r.label}
                      </label>
                    )
                  )}
                  <p className="mt-1 text-xs text-gray-500">
                    The payout right is given separately in the list of portal users.
                  </p>
                </fieldset>
                <Button type="submit" variant="primary" disabled={inviteMutation.isPending || !firmId} className="w-full justify-center">
                  {inviteMutation.isPending ? 'Sending…' : 'Send invitation'}
                </Button>
                {inviteMutation.isError && <ErrorText error={inviteMutation.error} fallback="Invitation failed" />}
              </div>
            </form>
          </aside>
        </div>
      )}
    </div>
  );
}
