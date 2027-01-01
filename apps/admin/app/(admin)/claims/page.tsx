'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Search, X, ArrowUpRight } from 'lucide-react';
import {
  getClaims,
  getClaimDetail,
  updateClaimStatus,
  CASE_TYPE_LABELS,
  ClaimCaseType,
  ClaimListItem,
  SUBMISSION_HOLD_LABELS,
  REVIEW_STATUS_LABELS,
} from '@/lib/admin-api';
import { quickStatuses } from '@/lib/claim-status-rules';
import {
  CLAIM_TABS,
  CLOSED_OPTIONS,
  HOLD_OPTIONS,
  INTAKE_OPTIONS,
  NO_ONE,
  changed,
  claimsPageUrl,
  claimsQuery,
  filterChips,
  filtersInUse,
  otherCaseOwner,
  parseClaimsPage,
  sortOf,
  switchTab,
  toggleSort,
  waitingOnLabel,
  type ClaimWork,
  type ClaimsPageState,
} from '@/lib/claims-view-rules';
import {
  Button,
  CLAIM_STATUS_LABEL,
  CLAIM_STATUS_TONE,
  EmptyState,
  ErrorText,
  Fact,
  FactGroup,
  Pagination,
  PageHeader,
  Pill,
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
import { StatusError } from '@/components/StatusError';

const CASE_STATE_LABELS: Record<string, string> = {
  new: 'new',
  downloaded: 'downloaded',
  submitted: 'sent to provider',
  response_received: 'response received',
  closed: 'closed',
};

// Product pill per case type (the list filters on caseType, not pensionType).
function ProductPill({ caseType }: { caseType: ClaimCaseType }) {
  return <Pill tone={caseType === 'bav_cashout' ? 'brand' : caseType === 'drv_refund' ? 'info' : 'neutral'}>{CASE_TYPE_LABELS[caseType]}</Pill>;
}

function Select({ id, label, value, onChange, children }: { id: string; label: string; value: string; onChange: (value: string) => void; children: ReactNode }) {
  return (
    <select id={id} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={`${inputClass} w-auto max-w-[220px]`}>
      <option value="">{label}</option>
      {children}
    </select>
  );
}

const Options = ({ of }: { of: [string, string][] }) => (
  <>
    {of.map(([value, label]) => (
      <option key={value} value={value}>{label}</option>
    ))}
  </>
);

/** Stage and reason, as the server says them. */
function StageCell({ claim }: { claim: ClaimListItem }) {
  const { work } = claim;
  return (
    <div className="max-w-sm">
      <div className="font-medium text-gray-900">{work?.stage ?? CLAIM_STATUS_LABEL[claim.status] ?? claim.status}</div>
      {work?.reason && <div className="text-xs text-gray-600">{work.reason}</div>}
      {work?.view === 'office' && work.office && <div className="text-xs text-gray-500">{work.office}</div>}
      {work?.stillOpen && <div className="mt-1"><Pill tone="wait">{work.stillOpen}</Pill></div>}
      {claim.submissionHold && (
        <div className="mt-1" title={claim.submissionHoldReason ?? undefined}>
          <Pill tone="wait">{SUBMISSION_HOLD_LABELS[claim.submissionHold]}</Pill>
        </div>
      )}
      {claim.reviewStatus && claim.reviewStatus !== 'approved' && !['preparation', 'closed'].includes(work?.view ?? '') && (
        <div className="mt-1">
          <Pill tone={claim.reviewStatus === 'pending' ? 'info' : 'wait'}>{REVIEW_STATUS_LABELS[claim.reviewStatus]}</Pill>
        </div>
      )}
    </div>
  );
}

function NextCell({ work, product }: { work?: ClaimWork; product: ClaimCaseType }) {
  if (!work) return <span className="text-xs text-gray-400">—</span>;
  const { next } = work;
  const waiting = waitingOnLabel(work, product);
  return (
    <div className="max-w-xs">
      {next ? (
        <>
          <div className="text-gray-900">{next.title}</div>
          <div className={`text-xs tabular-nums ${next.overdue ? 'font-medium text-red-700' : 'text-gray-600'}`}>
            {formatDate(next.date)}
            {next.overdue ? ' · overdue' : ''}
            {next.urgent ? ' · urgent' : ''}
            {work.moreSteps > 0 ? ` · ${work.moreSteps} more` : ''}
          </div>
        </>
      ) : (
        <span className="text-xs text-gray-500">No open task</span>
      )}
      {waiting && <div className="text-xs text-gray-500">Waiting on: {waiting}</div>}
    </div>
  );
}

export default function ClaimsPage() {
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  // The address is the state, so that Back and links keep the filters.
  const state = parseClaimsPage(params);
  const shown = filtersInUse(state);
  const [searchInput, setSearchInput] = useState(state.q);
  const [peekId, setPeekId] = useState<string | null>(null);

  useEffect(() => setSearchInput(state.q), [state.q]);

  const go = (next: ClaimsPageState) => router.replace(claimsPageUrl(next));
  const set = (change: Partial<ClaimsPageState>) => go(changed(state, change));

  const query = claimsQuery(state);
  const claimsList = useQuery({
    queryKey: ['admin-claims', query],
    queryFn: () => getClaims(query),
    placeholderData: keepPreviousData,
  });
  const data = claimsList.data;
  const counts = data?.counts;
  const offices = data?.offices ?? [];
  const owners = data?.owners ?? [];
  const peek = data?.claims.find((c) => c.id === peekId);
  const { sort, dir } = sortOf(state);
  const sorted = (column: string) => (sort === column ? dir : null);

  const chips = filterChips(state, {
    status: CLAIM_STATUS_LABEL,
    product: CASE_TYPE_LABELS,
    submissionHold: SUBMISSION_HOLD_LABELS,
    offices,
    owners,
  });

  return (
    <div>
      <PageHeader title="Claims" subtitle="Public-sector refund, bAV cash-out and DRV refund applications" />

      {/* Views */}
      <div className="mb-3 flex flex-wrap gap-1 border-b border-gray-200">
        {CLAIM_TABS.map((t) => {
          const active = t.key === state.view && !state.preset;
          return (
            <button
              key={t.key}
              onClick={() => go(switchTab(state, t.key))}
              aria-current={active ? 'page' : undefined}
              className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm ${
                active ? 'border-brand-dark font-medium text-brand-dark' : 'border-transparent text-gray-600 hover:text-gray-900'
              }`}
            >
              {t.label}
              {counts && (
                <span className={`rounded-full px-1.5 text-xs tabular-nums ${active ? 'bg-brand-light text-brand-dark' : 'bg-gray-100 text-gray-500'}`}>{counts[t.key]}</span>
              )}
            </button>
          );
        })}
      </div>

      {state.view === 'all' && !state.preset && (
        <div className="mb-3 flex flex-wrap items-center gap-1 text-sm">
          {INTAKE_OPTIONS.map(([value, label]) => {
            const active = state.intake === value;
            const n = counts && (value === 'only' ? counts.intake : value === 'without' ? counts.all - counts.intake : counts.all);
            return (
              <button key={value} onClick={() => set({ intake: value })} aria-pressed={active} className={`rounded-full px-3 py-1 ${active ? 'bg-brand-light font-medium text-brand-dark' : 'text-gray-600 hover:bg-gray-50'}`}>
                {label}
                {typeof n === 'number' && <span className="ml-1 text-xs tabular-nums">{n}</span>}
              </button>
            );
          })}
        </div>
      )}
      {(state.view === 'payout' || state.view === 'all') && (
        <p className="mb-3 text-sm">
          <Link href="/claims/missing-documents" className="text-gray-600 underline hover:text-gray-900">
            Payout: missing funds or Bescheid
          </Link>
        </p>
      )}

      {/* Filters */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          set({ q: searchInput.trim().slice(0, 100) });
        }}
        className="mb-2 flex flex-wrap items-center gap-2"
      >
        <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-gray-400" />
          <input id="claims-search" type="search" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="Name, email, file number or claim id" className={`${inputClass} pl-8`} />
        </div>
        <Button type="submit">Search</Button>
        <Select id="claims-office" label="Pension office" value={state.office} onChange={(office) => set({ office })}>
          <Options of={offices.map((o) => [o.key, o.label])} />
          <option value={NO_ONE}>Not known</option>
        </Select>
        <Select id="claims-owner" label="Employee" value={state.owner} onChange={(owner) => set({ owner })}>
          <Options of={owners.map((o) => [o.key, o.label])} />
          <option value={NO_ONE}>Nobody assigned</option>
        </Select>
        <Select id="claims-hold" label="Holds" value={shown.hold} onChange={(hold) => set({ hold })}>
          <Options of={HOLD_OPTIONS} />
          <Options of={Object.entries(SUBMISSION_HOLD_LABELS)} />
        </Select>
        {state.view === 'closed' && (
          <Select id="claims-closed" label="How it ended" value={state.closed} onChange={(closed) => set({ closed })}>
            <Options of={CLOSED_OPTIONS} />
          </Select>
        )}
        <Select id="claims-status" label="Status" value={shown.status} onChange={(status) => set({ status })}>
          <Options of={Object.entries(CLAIM_STATUS_LABEL)} />
        </Select>
        <Select id="claims-product" label="Product" value={shown.product} onChange={(product) => set({ product })}>
          <Options of={[['vbl_refund', 'Public refund'], ['bav_cashout', 'bAV cash-out'], ['drv_refund', 'DRV refund']]} />
        </Select>
        <Select id="claims-route" label="Handling" value={shown.route} onChange={(route) => set({ route })}>
          <Options of={[['direct', 'Direct (lettershop)'], ['law_firm', 'Law firm']]} />
        </Select>
      </form>
      {chips.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-1.5">
          {chips.map((c) => (
            <button key={c.label} onClick={() => set(c.clear)} className="inline-flex items-center gap-1 rounded-full border border-gray-300 bg-white px-2.5 py-0.5 text-xs text-gray-700 hover:bg-gray-50">
              {c.label}
              <X className="h-3 w-3" />
            </button>
          ))}
          <button onClick={() => set(Object.assign({}, ...chips.map((c) => c.clear)))} className="text-xs text-gray-500 hover:underline">Clear all</button>
        </div>
      )}

      {claimsList.isError && <ErrorText error={claimsList.error} fallback="Could not load the claims" />}
      {claimsList.isLoading ? (
        <Spinner full />
      ) : data && data.claims.length > 0 ? (
        <>
          <Table minWidth={1080}>
            <TableHead>
              <Th>Client</Th>
              <Th>Product</Th>
              <Th>Stage and reason</Th>
              <Th onClick={() => go(toggleSort(state, 'next'))} sorted={sorted('next')}>Next action</Th>
              <Th>Owner</Th>
              <Th onClick={() => go(toggleSort(state, 'submittedAt'))} sorted={sorted('submittedAt')}>Submitted</Th>
              <Th onClick={() => go(toggleSort(state, 'updatedAt'))} sorted={sorted('updatedAt')}>Updated</Th>
              <Th align="right"></Th>
            </TableHead>
            <TableBody>
              {data.claims.map((claim) => {
                const caseOwner = claim.work && otherCaseOwner(claim.work);
                return (
                  <tr
                    key={claim.id}
                    className={`cursor-pointer align-top ${peekId === claim.id ? 'bg-brand-light/60' : 'hover:bg-gray-50'}`}
                    onClick={() => setPeekId(claim.id)}
                  >
                    <Td>
                      <div className="font-medium text-gray-900">{claim.applicantName || 'Unnamed'}</div>
                      <div className="text-xs text-gray-500">{claim.applicantEmail}</div>
                      <div className="text-xs text-gray-500">{claim.lawFirmRef || claim.id.slice(0, 8).toUpperCase()}</div>
                    </Td>
                    <Td>
                      <ProductPill caseType={claim.caseType} />
                      {claim.pensionProvider && <div className="mt-0.5 text-xs text-gray-500">{claim.pensionProvider}</div>}
                      <div className="mt-0.5 text-xs text-gray-500">
                        {claim.handlingRoute === 'law_firm' ? `Law firm · ${CASE_STATE_LABELS[claim.lawFirmCaseState ?? 'new']}` : 'Direct'}
                      </div>
                      {claim.paymentStatus && (
                        <div className="mt-0.5 text-xs">
                          <StatusDot tone={claim.paymentStatus === 'paid' ? 'good' : claim.paymentStatus === 'failed' ? 'bad' : 'wait'}>Payment {claim.paymentStatus}</StatusDot>
                        </div>
                      )}
                    </Td>
                    <Td nowrap={false}>
                      <StageCell claim={claim} />
                      <div className="mt-1 text-xs">
                        <StatusDot tone={CLAIM_STATUS_TONE[claim.status] ?? 'neutral'}>{CLAIM_STATUS_LABEL[claim.status] ?? claim.status}</StatusDot>
                      </div>
                    </Td>
                    <Td nowrap={false}><NextCell work={claim.work} product={claim.caseType} /></Td>
                    <Td>
                      <div className="text-gray-900">{claim.work?.next?.owner.label ?? '—'}</div>
                      {caseOwner && <div className="text-xs text-gray-500">Case: {caseOwner}</div>}
                    </Td>
                    <Td className="tabular-nums text-gray-600">{formatDate(claim.submittedAt)}</Td>
                    <Td className="tabular-nums text-gray-600">{formatDate(claim.updatedAt)}</Td>
                    <Td align="right">
                      <Link href={`/claims/${claim.id}`} onClick={(e) => e.stopPropagation()} className="inline-flex items-center gap-1 text-xs text-gray-500 hover:text-brand-dark">
                        Open <ArrowUpRight className="h-3 w-3" />
                      </Link>
                    </Td>
                  </tr>
                );
              })}
            </TableBody>
          </Table>
          <Pagination page={data.page} limit={data.limit} total={data.total} onPage={(page) => go({ ...state, page })} />
        </>
      ) : data ? (
        <div className="border-t border-gray-200">
          <EmptyState icon={<FileText className="h-8 w-8" />} title="No claims match" hint={state.q ? `Nothing found for “${state.q}”.` : 'Try another view or clear the filters.'} />
        </div>
      ) : null}

      {peekId && (
        <PeekPanel
          id={peekId}
          work={peek?.work}
          onClose={() => setPeekId(null)}
          onChanged={() => {
            queryClient.invalidateQueries({ queryKey: ['admin-claims'] });
            queryClient.invalidateQueries({ queryKey: ['admin-stats'] });
          }}
        />
      )}
    </div>
  );
}

/** Row preview beside the list, so ops can triage without leaving it. */
function PeekPanel({ id, work, onClose, onChanged }: { id: string; work?: ClaimWork; onClose: () => void; onChanged: () => void }) {
  const detail = useQuery({ queryKey: ['admin-claim', id], queryFn: () => getClaimDetail(id) });
  const move = useMutation({
    mutationFn: ({ status, confirmed }: { status: string; confirmed?: string }) => updateClaimStatus(id, status, undefined, confirmed),
    onSuccess: () => {
      detail.refetch();
      onChanged();
    },
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const c = detail.data?.claim;
  const u = detail.data?.userInfo;
  const name = c?.firstName && c?.lastName ? `${c.firstName} ${c.lastName}` : u?.email ?? '…';

  return (
    <div className="fixed inset-y-0 right-0 z-30 flex w-full max-w-md flex-col border-l border-gray-200 bg-white shadow-xl">
      <div className="flex items-start justify-between gap-3 border-b border-gray-200 px-4 py-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-gray-900">{name}</p>
          {c && (
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <StatusDot tone={CLAIM_STATUS_TONE[c.status] ?? 'neutral'}>{CLAIM_STATUS_LABEL[c.status] ?? c.status}</StatusDot>
              <ProductPill caseType={c.caseType} />
            </div>
          )}
        </div>
        <div className="flex items-center gap-1">
          <Link href={`/claims/${id}`} className="inline-flex items-center gap-1 rounded-md bg-brand-accent px-3 py-1.5 text-sm font-medium text-brand-dark">
            Open <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></Button>
        </div>
      </div>
      <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4">
        {detail.isLoading || !c ? (
          <Spinner />
        ) : (
          <>
            {quickStatuses(c).length > 0 && (
              <div className="rounded-md bg-gray-50 p-3">
                <p className="mb-2 text-xs font-medium uppercase tracking-wide text-gray-500">Quick action</p>
                <div className="flex flex-wrap gap-2">
                  {quickStatuses(c).includes('processing') && <Button variant="primary" size="sm" disabled={move.isPending} onClick={() => move.mutate({ status: 'processing' })}>Move to processing</Button>}
                  {quickStatuses(c).includes('completed') && <Button variant="primary" size="sm" disabled={move.isPending} onClick={() => move.mutate({ status: 'completed' })}>Mark completed</Button>}
                  {quickStatuses(c).includes('rejected') && <Button variant="danger" size="sm" disabled={move.isPending} onClick={() => move.mutate({ status: 'rejected' })}>Reject</Button>}
                </div>
                {move.isError && <div className="mt-2"><StatusError error={move.error} pending={move.isPending} onConfirm={(confirmed) => move.mutate({ status: 'completed', confirmed })} /></div>}
              </div>
            )}
            {work && (
              <FactGroup title="Where it stands">
                <Fact label="View" value={CLAIM_TABS.find((t) => t.key === work.view)?.label ?? 'Application not finished'} />
                <Fact label="Waiting on" value={waitingOnLabel(work, c.caseType)} />
                <Fact label="Stage" value={work.stage} wide />
                <Fact label="Reason" value={work.reason} wide />
                {work.stillOpen && <Fact label="Still open" value={work.stillOpen} wide />}
                <Fact label="Next action" value={work.next ? `${work.next.title} · ${formatDate(work.next.date)}` : null} wide />
                <Fact label="Task owner" value={work.next?.owner.label} />
                <Fact label="Case owner" value={work.caseOwner?.label} />
                {c.caseType === 'drv_refund' && <Fact label="Pension office" value={work.office} wide />}
              </FactGroup>
            )}
            <FactGroup title="Overview">
              <Fact label="Email" value={u?.email} wide />
              <Fact label="Submitted" value={formatDate(c.submittedAt, true)} />
              <Fact label="Updated" value={formatDate(c.updatedAt, true)} />
              <Fact label="Handling" value={c.handlingRoute === 'law_firm' ? `Law firm · ${CASE_STATE_LABELS[c.lawFirmCaseState ?? 'new']}${c.lawFirmRef ? ` · ${c.lawFirmRef}` : ''}` : 'Direct via lettershop'} wide />
              <Fact label="Payment" value={c.paymentStatus} />
              <Fact label="Package" value={c.pdfS3Key ? 'generated' : 'not yet'} />
              <Fact label="On hold" value={c.submissionHold ? SUBMISSION_HOLD_LABELS[c.submissionHold] : null} wide />
            </FactGroup>
            {c.caseType === 'bav_cashout' && (
              <FactGroup title="bAV">
                <Fact label="Route" value={c.drvRefundReceived === true ? 'A · DRV refund' : c.drvRefundReceived === false ? 'B · small entitlement' : null} />
                <Fact label="Provider" value={c.bavProviderName} />
                <Fact label="Employer" value={c.employerName} wide />
                <Fact label="Addressee" value={c.bavRecipientName} wide />
              </FactGroup>
            )}
            <FactGroup title="Claimant">
              <Fact label="Date of birth" value={formatDate(c.dateOfBirth)} />
              <Fact label="Nationality" value={c.nationality} />
              <Fact label="Address" value={[c.currentAddressLine1, [c.currentPostalCode, c.currentCity].filter(Boolean).join(' '), c.currentCountry].filter(Boolean).join(', ') || null} wide />
            </FactGroup>
            <FactGroup title="Documents">
              <Fact label="Uploaded" value={`${detail.data!.documents.length} file${detail.data!.documents.length === 1 ? '' : 's'}`} />
              <Fact label="Latest activity" value={detail.data!.workflow[0] ? formatDate(detail.data!.workflow[0].createdAt, true) : null} />
            </FactGroup>
          </>
        )}
      </div>
    </div>
  );
}

// Keep the list item type referenced for editors that strip unused imports.
export type { ClaimListItem };
