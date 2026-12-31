'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  MessageSquare,
  Clock,
  Scale,
  Inbox,
  FileText,
  Eye,
  Copy,
  Check,
  Mail,
} from 'lucide-react';
import {
  addNote,
  getClaimCorrespondence,
  getClaimDetail,
  getCorrespondenceDownloadUrl,
  getDocumentDownloadUrl,
  getPackageDownloadUrl,
  regeneratePackage,
  releaseClaimToFirm,
  rereleaseClaimToFirm,
  correctPostingDate,
  getEditedPostingDrafts,
  setClaimRouting,
  updateClaimStatus,
  CASE_TYPE_LABELS,
  ClaimHandlingRoute,
  ClaimPayoutTarget,
} from '@/lib/admin-api';
import { V0901AnswersCard } from '@/components/V0901AnswersCard';
import { DrvPackDataCard } from '@/components/DrvPackDataCard';
import { LateSpouseCard } from '@/components/LateSpouseCard';
import { employersShown } from '@/lib/claim-employer-rules';
import { ClientDetailsCard } from '@/components/ClientDetailsCard';
import { EscrowPayoutCard } from '@/components/EscrowPayoutCard';
import { DeregistrationSurchargeCard } from '@/components/DeregistrationSurchargeCard';
import { PayoutCustomerPanel } from '@/components/payout-customers/PayoutCustomerPanel';
import { DirectSubmissionCard } from '@/components/DirectSubmissionCard';
import { ClaimReviewCard } from '@/components/ClaimReviewCard';
import { IdentityStepCard } from '@/components/IdentityStepCard';
import { PaperOriginalsCard } from '@/components/PaperOriginalsCard';
import { DocumentRemindersCard } from '@/components/DocumentRemindersCard';
import { identityHistoryTitle } from '@/lib/identity-window-rules';
import { OrderCard } from '@/components/OrderCard';
import { ClientEmailsCard } from '@/components/ClientEmailsCard';
import { ContactHistoryCard } from '@/components/ContactHistoryCard';
import { SentUpdateLink } from '@/components/ClientUpdateTools';
import { StaffTasksCard } from '@/components/StaffTasksCard';
import { ClaimStageCard } from '@/components/claim/ClaimStageCard';
import { ClaimTabBar, ClaimTabPanel } from '@/components/claim/ClaimTabs';
import { useClaimTab } from '@/components/claim/useClaimTab';
import { useScrollToHash } from '@/components/home/useScrollToHash';
import { InternalReviewsCard } from '@/components/InternalReviewsCard';
import { PrivacyRequestsCard } from '@/components/PrivacyRequestsCard';
import { PackVersionsCard } from '@/components/PackVersionsCard';
import {
  CustomerViewLog,
  ViewAsCustomerButton,
} from '@/components/CustomerView';
import { EligibilityCard } from '@/components/EligibilityCard';
import { CorrectionHoldCard } from '@/components/CorrectionHoldCard';
import { DocumentSigningCard } from '@/components/DocumentSigningCard';
import { IdentityCorrectionCard } from '@/components/IdentityCorrectionCard';
import { RejectionCard } from '@/components/RejectionCard';
import { ComplaintCard } from '@/components/ComplaintCard';
import { RefilingCard } from '@/components/RefilingCard';
import { CaseDatesCard } from '@/components/CaseDatesCard';
import { ClientRequestsCard } from '@/components/ClientRequestsCard';
import { DocumentDispatchCard } from '@/components/DocumentDispatchCard';
import { AccountFilesCard } from '@/components/AccountFilesCard';
import { accountFileHistoryTitle } from '@/lib/account-file-rules';
import { ClaimLettersCard } from '@/components/ClaimLettersCard';
import {
  Button,
  CLAIM_STATUS_LABEL,
  CLAIM_STATUS_TONE,
  ErrorText,
  Field,
  Pill,
  Spinner,
  StatusDot,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
  formatBytes,
  formatDate,
  inputClass,
} from '@/components/ui';
import { DocumentViewer, ViewerDoc } from '@/components/DocumentViewer';
import {
  BavRecipientEditor,
  SubmissionHoldBanner,
  WithdrawalBanner,
} from '@/components/claim-hold';
import { ClosedCaseBanner } from '@/components/ClosedCaseBanner';
import {
  ClosedCaseLock,
  ClosedCaseProvider,
} from '@/components/ClosedCaseLock';
import { closedCaseBlock } from '@/lib/closed-case-controls';
import { useCan } from '@/contexts/AuthContext';
import { BavLetterSettingsCard } from '@/components/BavLetterSettingsCard';
import { PartnerAttributionCard } from '@/components/PartnerAttributionCard';
import { FriendReferralCard } from '@/components/FriendReferralCard';

const STAGE_REASON_LABELS: Record<string, string> = {
  contract_ended: 'Contract ended / not renewed',
  health: 'Health reasons / injury',
  career_change: 'Career change',
  retirement: 'Retirement',
  relocation: 'Relocation',
  other: 'Other',
};

const CLAIM_TYPE_LABELS: Record<string, string> = {
  surviving_spouse: 'Surviving spouse',
};

const VALID_TRANSITIONS: Record<string, string[]> = {
  submitted: ['processing'],
  processing: ['completed', 'rejected'],
};

const CASE_STATE_LABELS: Record<string, string> = {
  new: 'New, not downloaded yet',
  downloaded: 'Package downloaded',
  submitted: 'Sent to the provider',
  response_received: 'Response received',
  closed: 'Closed by the firm',
};

const FIRM_EVENT_LABELS: Record<string, string> = {
  downloaded: 'downloaded the package',
  submitted: 'sent the letter to the provider',
  response_received: 'recorded a response from the provider',
  closed: 'closed the case',
  reference_set: 'set the file number',
  correspondence_uploaded: 'uploaded correspondence',
  drv_letter_received: 'filed a DRV letter (return channel)',
};

const ROLE_LABELS: Record<string, string> = {
  passport: 'Passport',
  payslip: 'Payslip',
  abmeldung: 'Abmeldung',
  bank_statement: 'Bank statement',
  certified_id_form: 'Certified ID form',
  health_insurance: 'Health insurance',
  drv_refund_decision: 'DRV refund decision',
  pension_statement: 'Pension statement',
  provider_form: 'Provider form',
  employer_consent: 'Employer consent',
  employment_end_proof: 'Employment end proof',
  foreign_health_insurance: 'Foreign health insurance',
  bank_proof: 'Bank proof',
  death_certificate: 'Death certificate',
  deceased_passport: 'Late spouse’s passport',
  marriage_certificate: 'Marriage certificate',
  account_file: 'Uploaded to the client’s account',
};

function maskIban(iban: string | null) {
  if (!iban) return null;
  const c = iban.replace(/\s+/g, '');
  return c.length <= 8 ? c : `${c.slice(0, 4)} **** **** ${c.slice(-4)}`;
}

interface TimelineItem {
  id: string;
  at: string;
  kind: 'status' | 'handling' | 'note' | 'firm' | 'file' | 'message';
  title: string;
  body?: string | null;
  actor?: string | null;
  /** Client update: opens the text as sent. */
  sentTaskId?: string | null;
}

/** Flat label/value row, Stripe-style: label left in grey, value right. */
function Row({ label, value }: { label: string; value: React.ReactNode }) {
  if (value === null || value === undefined || value === '' || value === '—')
    return null;
  return (
    <div className="grid grid-cols-[140px_minmax(0,1fr)] gap-3 py-1.5 text-sm">
      <dt className="text-gray-500">{label}</dt>
      <dd className="min-w-0 break-words text-gray-900">{value}</dd>
    </div>
  );
}

function Section({
  id,
  title,
  action,
  children,
}: {
  id?: string;
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-24 border-t border-gray-200 pt-4">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-base font-semibold text-gray-900">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function RailGroup({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="border-t border-gray-200 pt-3">
      <h3 className="mb-1 text-sm font-semibold text-gray-900">{title}</h3>
      <dl>{children}</dl>
    </section>
  );
}

function RailRow({ label, value }: { label: string; value: React.ReactNode }) {
  if (value === null || value === undefined || value === '' || value === '—')
    return null;
  return (
    <div className="py-1">
      <dt className="text-xs text-gray-500">{label}</dt>
      <dd className="break-words text-sm text-gray-900">{value}</dd>
    </div>
  );
}

function CopyId({ id }: { id: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      onClick={() => {
        navigator.clipboard?.writeText(id).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
      className="inline-flex items-center gap-1 font-mono text-xs text-gray-600 hover:text-brand-dark"
      title="Copy claim id"
    >
      {id}
      {done ? (
        <Check className="h-3 w-3 text-emerald-600" />
      ) : (
        <Copy className="h-3 w-3" />
      )}
    </button>
  );
}

function TimelineList({ items }: { items: TimelineItem[] }) {
  if (items.length === 0)
    return <p className="text-sm text-gray-400">Nothing recorded yet.</p>;
  return (
    <ol className="space-y-3">
      {items.map((item) => {
        const Icon =
          item.kind === 'message'
            ? Mail
            : item.kind === 'note'
              ? MessageSquare
              : item.kind === 'firm'
                ? Scale
                : item.kind === 'file'
                  ? Inbox
                  : Clock;
        return (
          <li key={item.id} className="flex gap-3">
            <span className="mt-0.5 flex h-5 w-5 flex-none items-center justify-center rounded-full bg-gray-100 text-gray-500">
              <Icon className="h-3 w-3" />
            </span>
            <div className="min-w-0">
              <p className="text-sm text-gray-900">{item.title}</p>
              {item.body && (
                <p className="whitespace-pre-line text-sm text-gray-600">
                  {item.body}
                </p>
              )}
              {item.sentTaskId && <SentUpdateLink taskId={item.sentTaskId} />}
              <p className="text-xs text-gray-400">
                {formatDate(item.at, true)}
                {item.actor ? ` · ${item.actor}` : ''}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export default function ClaimDetailPage() {
  const { id } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const manager = useCan()('closed_cases.manage');

  const [pendingStatus, setPendingStatus] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState('');
  const [composing, setComposing] = useState(false);
  const [newNote, setNewNote] = useState('');
  const [routeForm, setRouteForm] = useState<{
    handlingRoute: ClaimHandlingRoute;
    payoutTarget: ClaimPayoutTarget;
    lawFirmRef: string;
    note: string;
  } | null>(null);
  const [postingForm, setPostingForm] = useState<{
    date: string;
    reason: string;
  } | null>(null);
  const [viewer, setViewer] = useState<ViewerDoc | null>(null);
  const [editingRecipient, setEditingRecipient] = useState(false);

  const detailQuery = useQuery({
    queryKey: ['admin-claim', id],
    queryFn: () => getClaimDetail(id),
    enabled: !!id,
  });
  const {
    tab,
    hash,
    releaseId: openRelease,
    setTab,
  } = useClaimTab(id, !!detailQuery.data);
  // Links from Home name the section of the task; useClaimTab opens its tab.
  useScrollToHash(
    !!detailQuery.data,
    `${id}:${useSearchParams().get('task')}:${hash}`
  );
  const isLawFirmClaim = detailQuery.data?.claim.handlingRoute === 'law_firm';
  const exchangeQuery = useQuery({
    queryKey: ['admin-claim-correspondence', id],
    queryFn: () => getClaimCorrespondence(id),
    enabled: !!id && isLawFirmClaim,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['admin-claim', id] });
    queryClient.invalidateQueries({
      queryKey: ['admin-claim-correspondence', id],
    });
    queryClient.invalidateQueries({ queryKey: ['admin-claim-review', id] });
    // The payout card depends on the claim's status, hold and withdrawal.
    queryClient.invalidateQueries({ queryKey: ['admin-escrow-payout', id] });
    // Automatic tasks open and close with the work on this page.
    queryClient.invalidateQueries({ queryKey: ['staff-tasks'] });
    queryClient.invalidateQueries({ queryKey: ['admin-claims'] });
    queryClient.invalidateQueries({ queryKey: ['admin-stats'] });
    queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
  };

  const statusMutation = useMutation({
    mutationFn: ({ status, note }: { status: string; note?: string }) =>
      updateClaimStatus(id, status, note),
    onSuccess: () => {
      setPendingStatus(null);
      setStatusNote('');
      invalidate();
    },
  });
  const noteMutation = useMutation({
    mutationFn: (note: string) => addNote(id, note),
    onSuccess: () => {
      setNewNote('');
      setComposing(false);
      invalidate();
    },
  });
  const routingMutation = useMutation({
    mutationFn: (input: NonNullable<typeof routeForm>) =>
      setClaimRouting(id, {
        handlingRoute: input.handlingRoute,
        payoutTarget:
          input.handlingRoute === 'law_firm' ? input.payoutTarget : null,
        lawFirmRef:
          input.handlingRoute === 'law_firm'
            ? input.lawFirmRef.trim() || null
            : null,
        note: input.note.trim() || undefined,
      }),
    onSuccess: () => {
      setRouteForm(null);
      invalidate();
    },
  });
  const regenerateMutation = useMutation({
    mutationFn: () => regeneratePackage(id),
    onSuccess: invalidate,
  });
  const releaseMutation = useMutation({
    mutationFn: () => releaseClaimToFirm(id),
    onSuccess: invalidate,
  });
  const rereleaseMutation = useMutation({
    mutationFn: () => rereleaseClaimToFirm(id),
    onSuccess: invalidate,
  });

  const editedDraftsQuery = useQuery({
    queryKey: ['admin-posting-drafts', id],
    queryFn: () => getEditedPostingDrafts(id),
    enabled: !!postingForm,
    staleTime: 0,
  });
  const postingMutation = useMutation({
    mutationFn: (input: { date: string; reason: string }) =>
      correctPostingDate(id, input),
    onSuccess: () => {
      setPostingForm(null);
      invalidate();
      queryClient.invalidateQueries({
        queryKey: ['admin-client-update-case', id],
      });
    },
  });

  const timeline = useMemo<TimelineItem[]>(() => {
    if (!detailQuery.data) return [];
    const items: TimelineItem[] = detailQuery.data.workflow.map((entry) => {
      const meta = (entry.metadata ?? {}) as Record<string, any>;
      if (meta.type === 'admin_note')
        return {
          id: entry.id,
          at: entry.createdAt,
          kind: 'note',
          title: 'Note',
          body: meta.note,
          actor: 'ops',
        };
      if (meta.type === 'client_message')
        return {
          id: entry.id,
          at: entry.createdAt,
          kind: 'message',
          title: `E-mail to the client: ${meta.subject}`,
          body: meta.body,
          actor: meta.adminEmail ?? 'ops',
        };
      if (meta.type === 'client_update')
        return {
          id: entry.id,
          at: entry.createdAt,
          kind: 'message',
          title: `Client update sent: ${meta.subject}`,
          body: meta.promisedUpdateDate
            ? `Next update promised by ${formatDate(meta.promisedUpdateDate)}`
            : null,
          actor: meta.adminEmail ?? 'ops',
          sentTaskId: meta.taskId,
        };
      if (meta.type === 'law_firm_event') {
        return {
          id: entry.id,
          at: entry.createdAt,
          kind: 'firm',
          title: `Law firm ${FIRM_EVENT_LABELS[String(meta.event)] ?? String(meta.event)}${meta.channel ? ` by ${meta.channel}` : ''}${meta.date ? ` on ${formatDate(meta.date)}` : ''}${meta.lawFirmRef ? ` (${meta.lawFirmRef})` : ''}`,
          body: meta.note ?? null,
          actor: 'law firm',
        };
      }
      if (meta.type === 'posting_date_corrected') {
        return {
          id: entry.id,
          at: entry.createdAt,
          kind: 'handling',
          title: `Posting date corrected from ${formatDate(meta.previousDate)} to ${formatDate(meta.correctedDate)}`,
          body: meta.reason ?? null,
          actor: meta.adminEmail ?? 'ops',
        };
      }
      const identityTitle = identityHistoryTitle(meta);
      if (identityTitle)
        return {
          id: entry.id,
          at: entry.createdAt,
          kind: 'handling',
          title: identityTitle,
          body: meta.note ?? null,
          actor: entry.triggeredBy,
        };
      const accountFileTitle = accountFileHistoryTitle(meta);
      if (accountFileTitle)
        return {
          id: entry.id,
          at: entry.createdAt,
          kind: 'handling',
          title: accountFileTitle,
          body: meta.note ?? null,
          actor: 'ops',
        };
      if (meta.action === 'submission_hold_set') {
        return {
          id: entry.id,
          at: entry.createdAt,
          kind: 'handling',
          title: `On hold: ${String(meta.hold).replace(/_/g, ' ')}`,
          body: meta.reason ?? null,
          actor: entry.triggeredBy,
        };
      }
      if (meta.action === 'submission_hold_cleared') {
        return {
          id: entry.id,
          at: entry.createdAt,
          kind: 'handling',
          title: `Hold resolved: ${String(meta.hold).replace(/_/g, ' ')}`,
          body: meta.note ?? null,
          actor: entry.triggeredBy,
        };
      }
      if (meta.action === 'withdrawal_not_effective') {
        return {
          id: entry.id,
          at: entry.createdAt,
          kind: 'handling',
          title: 'Withdrawal recorded as not effective',
          body: meta.note ?? null,
          actor: 'ops',
        };
      }
      if (
        meta.action === 'closed_case_access_restored' ||
        meta.action === 'closed_case_access_ended'
      ) {
        return {
          id: entry.id,
          at: entry.createdAt,
          kind: 'handling',
          title:
            meta.action === 'closed_case_access_restored'
              ? 'Access to the closed case restored for case managers'
              : 'Restored access to the closed case ended',
          body: meta.note ?? null,
          actor: 'ops',
        };
      }
      if (meta.action === 'bav_recipient_update') {
        return {
          id: entry.id,
          at: entry.createdAt,
          kind: 'handling',
          title: `Letter recipient set${meta.savedToProviderMatrix ? ' (saved to the provider matrix)' : ''}`,
          body: meta.recipient
            ? [
                meta.recipient.bavRecipientName,
                meta.recipient.bavRecipientStreet,
                [
                  meta.recipient.bavRecipientPostalCode,
                  meta.recipient.bavRecipientCity,
                ]
                  .filter(Boolean)
                  .join(' '),
              ]
                .filter(Boolean)
                .join(', ')
            : null,
          actor: 'ops',
        };
      }
      if (meta.action === 'v0901_answers_update') {
        return {
          id: entry.id,
          at: entry.createdAt,
          kind: 'handling',
          title: 'V0901 answers changed',
          body: null,
          actor: 'ops',
        };
      }
      if (
        meta.action === 'decision_type_overridden' ||
        meta.action === 'decision_upload_rejected'
      ) {
        return {
          id: entry.id,
          at: entry.createdAt,
          kind: 'handling',
          title:
            meta.action === 'decision_type_overridden'
              ? 'Recorded as a refund decision although it did not read as one'
              : meta.byStaff
                ? 'Recorded file rejected: not the refund decision'
                : 'Client upload rejected: not the refund decision',
          body: meta.note ?? null,
          actor: 'ops',
        };
      }
      if (meta.type === 'direct_submission') {
        const title =
          (
            {
              direct_pack_generated: 'Direct pack generated',
              direct_pack_released: 'Direct pack released for dispatch',
              direct_pack_release_withdrawn: 'Direct pack release withdrawn',
              direct_submission_dispatched: `Submitted to the DRV${meta.date ? ` on ${formatDate(meta.date)}` : ''}${meta.sender ? ` by ${meta.sender}` : ''}`,
              direct_refund_payment_confirmed: `Client confirmed payment${meta.date ? ` (${formatDate(meta.date)})` : ''}`,
            } as Record<string, string>
          )[String(meta.action)] ?? String(meta.action);
        return {
          id: entry.id,
          at: entry.createdAt,
          kind: 'handling',
          title,
          body: meta.note ?? null,
          actor: 'ops',
        };
      }
      if (
        typeof meta.action === 'string' &&
        (meta.action.startsWith('review_') || meta.action === 'firm_pack_reset')
      ) {
        const title =
          (
            {
              review_pending: 'Waiting for the ATLAES check',
              review_approved: 'Checked and approved by ATLAES',
              review_files_changed: 'A file changed: back to the check',
              released_to_firm: 'Released to the law firm by ATLAES',
              review_changes_requested: 'Correction requested from the client',
              review_correction_received: `Client uploaded the correction${meta.fileName ? `: ${meta.fileName}` : ''}`,
              review_correction_accepted: 'Correction accepted',
              review_correction_closed: 'Correction request closed',
              review_file_from_set: meta.fileFrom
                ? `Earliest filing date set to ${formatDate(meta.fileFrom)}`
                : 'Earliest filing date removed',
              review_document_replaced: `Document replaced${meta.fileName ? `: ${meta.fileName}` : ''}`,
              review_file_from_confirm_sent:
                '“Anything changed?” e-mail sent before the filing date',
              firm_pack_reset:
                'Firm pack discarded (rebuilt on the next download)',
            } as Record<string, string>
          )[meta.action] ?? meta.action.replace(/_/g, ' ');
        return {
          id: entry.id,
          at: entry.createdAt,
          kind: 'handling',
          title,
          body: meta.note ?? null,
          actor: entry.triggeredBy,
        };
      }
      if (meta.type === 'review_pullback') {
        return {
          id: entry.id,
          at: entry.createdAt,
          kind: 'handling',
          title: `Taken back for the ATLAES check${meta.wasReleased ? ' (was visible to the firm)' : ''}`,
          body: null,
          actor: 'system',
        };
      }
      if (meta.action === 'handling_route_update') {
        return {
          id: entry.id,
          at: entry.createdAt,
          kind: 'handling',
          title: `Handling changed to ${meta.handlingRoute === 'law_firm' ? 'law firm' : 'direct'}${meta.payoutTarget === 'law_firm' ? ', payout to Anderkonto' : ''}`,
          body: meta.note ?? null,
          actor: 'ops',
        };
      }
      return {
        id: entry.id,
        at: entry.createdAt,
        kind: 'status',
        title:
          entry.previousState && entry.previousState !== entry.state
            ? `${CLAIM_STATUS_LABEL[entry.previousState] ?? entry.previousState} → ${CLAIM_STATUS_LABEL[entry.state] ?? entry.state}`
            : `${CLAIM_STATUS_LABEL[entry.state] ?? entry.state}`,
        body: meta.note ?? null,
        actor: entry.triggeredBy,
      };
    });
    for (const c of exchangeQuery.data?.correspondence ?? []) {
      if (!c.createdAt) continue;
      items.push({
        id: `c-${c.id}`,
        at: c.createdAt,
        kind: 'file',
        title:
          c.direction === 'provider_in'
            ? `Provider correspondence uploaded: ${c.document?.fileName ?? 'file'}`
            : c.direction === 'package_out'
              ? 'Letter package generated'
              : c.direction === 'copy_out'
                ? 'Copy print generated'
                : 'Note from the firm',
        body: c.note,
        actor:
          c.direction === 'provider_in'
            ? (c.uploadedBy?.email ?? 'law firm')
            : 'system',
      });
    }
    return items.sort(
      (a, b) => new Date(b.at).getTime() - new Date(a.at).getTime()
    );
  }, [detailQuery.data, exchangeQuery.data]);

  if (detailQuery.isLoading) return <Spinner full />;
  if (detailQuery.error || !detailQuery.data)
    return <p className="text-sm text-gray-500">Claim not found.</p>;

  const { claim, documents, userInfo, withdrawal, closedCase } =
    detailQuery.data;
  const ended =
    ['rejected', 'completed'].includes(claim.status) ||
    (!!withdrawal &&
      (!withdrawal.notEffective ||
        claim.submissionHold === 'withdrawal_received'));
  // Closed case: the reason replaces the tooltip these buttons have.
  const blockedHandling = closedCaseBlock('handling', closedCase, manager);
  const blockedRelease = closedCaseBlock('firmRelease', closedCase, manager);
  const blockedPosting = closedCaseBlock('postingDate', closedCase, manager);
  const blockedPackage = closedCaseBlock('package', closedCase, manager);
  const blockedStatus = closedCaseBlock('status', closedCase, manager);
  const restrictedDocuments = new Set(
    documents.filter((d) => d.restricted).map((d) => d.documentId)
  );
  const name =
    claim.firstName && claim.lastName
      ? `${claim.firstName} ${claim.lastName}`
      : userInfo?.firstName && userInfo?.lastName
        ? `${userInfo.firstName} ${userInfo.lastName}`
        : 'Unnamed claimant';
  const nextStatuses = VALID_TRANSITIONS[claim.status] || [];
  const currentRoute: ClaimHandlingRoute = claim.handlingRoute ?? 'direct';
  const isBav = claim.caseType === 'bav_cashout';
  const employers = employersShown(claim);
  const isDrv = claim.caseType === 'drv_refund';
  // DRV refunds label the route "Submission route" (direct spec 29 Oct 2026).
  const routeLabel = (r: ClaimHandlingRoute) =>
    isDrv
      ? r === 'law_firm'
        ? 'Via Vividius'
        : 'Direct client submission'
      : r === 'law_firm'
        ? 'Law firm (Vividius)'
        : 'Direct via lettershop';
  // The bAV package and the VBL L203 are built here; DRV packs at the firm's download.
  const canRegenerate = !isDrv && claim.status !== 'draft';
  const isStage =
    claim.pensionProvider === 'VddB' || claim.pensionProvider === 'VddKO';
  // Law-firm release state: assigned → released (visible) → submitted by the firm → re-releasable for 24 h.
  const rereleaseActive =
    !!claim.lawFirmRereleasedUntil &&
    new Date(claim.lawFirmRereleasedUntil).getTime() > Date.now();
  const firmVisibility = !claim.lawFirmId
    ? null
    : !claim.lawFirmReleasedAt
      ? 'not released'
      : claim.lawFirmSubmittedAt
        ? rereleaseActive
          ? `re-released until ${formatDate(claim.lawFirmRereleasedUntil, true)}`
          : 'hidden (submitted by the firm)'
        : ended
          ? claim.lawFirmDownloadedAt
            ? 'yes, marked “Versand gesperrt” (the firm has the pack and may have posted it)'
            : 'no, the claim ended before it was filed'
          : claim.lawFirmStoppedAt
            ? 'yes, marked “Versand gesperrt” (the firm has the pack and may have posted it)'
            : 'visible to the firm';
  // The firm sees a case only after the ATLAES check (ClaimReviewCard).
  // GPR: “Release to the law firm” is in the ATLAES check below.
  const canRelease =
    claim.caseType !== 'drv_refund' &&
    currentRoute === 'law_firm' &&
    !!claim.lawFirmId &&
    claim.status !== 'draft' &&
    !ended &&
    !claim.submissionHold &&
    !claim.lawFirmSubmittedAt &&
    !claim.lawFirmStoppedAt &&
    claim.reviewStatus === 'approved';
  const canRerelease =
    currentRoute === 'law_firm' &&
    !!claim.lawFirmReleasedAt &&
    !!claim.lawFirmSubmittedAt &&
    !rereleaseActive;
  const stage = claim.stageDetails ?? {};
  const openRecipientEditor = () => {
    setTab('documents');
    setEditingRecipient(true);
    setTimeout(
      () =>
        document
          .getElementById('bav-recipient-editor')
          ?.scrollIntoView({ behavior: 'smooth', block: 'center' }),
      50
    );
  };
  const routeLocked =
    !!claim.lettershopSubmissionId && currentRoute === 'direct';
  const correspondenceFiles = (exchangeQuery.data?.correspondence ?? []).filter(
    (c) => c.document
  );

  const openRouteForm = () =>
    setRouteForm({
      handlingRoute: currentRoute,
      payoutTarget: claim.payoutTarget ?? 'client',
      lawFirmRef: claim.lawFirmRef ?? '',
      note: '',
    });

  return (
    <ClosedCaseProvider closedCase={closedCase}>
      <div>
        {/* Header */}
        <div className="mb-6">
          <p className="mb-1 text-xs font-medium uppercase tracking-wide text-gray-500">
            Claim · {CASE_TYPE_LABELS[claim.caseType]}
            {claim.pensionProvider && !isBav
              ? ` · ${claim.pensionProvider}`
              : ''}
          </p>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className="flex flex-wrap items-center gap-3 text-2xl font-semibold text-gray-900">
                {name}
                <StatusDot tone={CLAIM_STATUS_TONE[claim.status] ?? 'neutral'}>
                  {CLAIM_STATUS_LABEL[claim.status] ?? claim.status}
                </StatusDot>
              </h1>
              <p className="mt-1 text-sm text-gray-500">
                {userInfo?.email}
                {claim.submittedAt
                  ? ` · submitted ${formatDate(claim.submittedAt, true)}`
                  : ' · not submitted'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {isDrv && <ViewAsCustomerButton claimId={claim.id} />}
              {nextStatuses
                .filter((s) => !(isDrv && s === 'rejected'))
                .map((s) => (
                  <Button
                    key={s}
                    disabled={!!blockedStatus}
                    title={blockedStatus ?? undefined}
                    variant={s === 'rejected' ? 'danger' : 'primary'}
                    onClick={() =>
                      setPendingStatus(pendingStatus === s ? null : s)
                    }
                  >
                    {s === 'processing'
                      ? 'Move to processing'
                      : s === 'completed'
                        ? 'Mark completed'
                        : 'Reject'}
                  </Button>
                ))}
              <Button
                onClick={openRouteForm}
                disabled={!!blockedHandling || routeLocked || !!routeForm}
                title={
                  blockedHandling ??
                  (routeLocked ? 'Already sent to the lettershop' : undefined)
                }
              >
                Change handling
              </Button>
              {canRegenerate && (
                <ClosedCaseLock control="package">
                  <Button
                    disabled={regenerateMutation.isPending}
                    onClick={() => regenerateMutation.mutate()}
                  >
                    {regenerateMutation.isPending
                      ? 'Generating…'
                      : 'Regenerate package'}
                  </Button>
                </ClosedCaseLock>
              )}
              {canRelease && (
                <Button
                  disabled={!!blockedRelease || releaseMutation.isPending}
                  onClick={() => releaseMutation.mutate()}
                  title={
                    blockedRelease ??
                    (claim.lawFirmReleasedAt
                      ? 'Release again (resets the release date)'
                      : 'Make the case visible to the firm')
                  }
                >
                  {releaseMutation.isPending
                    ? 'Releasing…'
                    : claim.lawFirmReleasedAt
                      ? 'Release again'
                      : 'Release to firm'}
                </Button>
              )}
              {canRerelease && (
                <Button
                  disabled={!!blockedRelease || rereleaseMutation.isPending}
                  onClick={() => rereleaseMutation.mutate()}
                  title={
                    blockedRelease ?? 'Visible to the firm for another 24 hours'
                  }
                >
                  {rereleaseMutation.isPending
                    ? 'Re-releasing…'
                    : 'Re-release for 24 h'}
                </Button>
              )}
              {currentRoute === 'law_firm' && claim.lawFirmSubmittedAt && (
                <Button
                  disabled={!!blockedPosting || !!postingForm}
                  onClick={() => {
                    postingMutation.reset();
                    setPostingForm({
                      date: claim.lawFirmSubmittedAt!.slice(0, 10),
                      reason: '',
                    });
                  }}
                  title={
                    blockedPosting ??
                    'The date the firm recorded for sending the case'
                  }
                >
                  Correct posting date
                </Button>
              )}
            </div>
          </div>
          {(releaseMutation.isError || rereleaseMutation.isError) && (
            <div className="mt-2">
              <ErrorText
                error={releaseMutation.error ?? rereleaseMutation.error}
                fallback="Could not release the case"
              />
            </div>
          )}
          {pendingStatus && !blockedStatus && (
            <div className="mt-3 flex flex-wrap items-end gap-2 rounded-md border border-gray-200 bg-white p-3">
              <div className="min-w-[240px] flex-1">
                <Field
                  label={`Note for “${CLAIM_STATUS_LABEL[pendingStatus] ?? pendingStatus}” (optional)`}
                  htmlFor="status-note"
                >
                  <input
                    id="status-note"
                    value={statusNote}
                    onChange={(e) => setStatusNote(e.target.value)}
                    className={inputClass}
                    autoFocus
                  />
                </Field>
              </div>
              <Button
                variant="primary"
                disabled={statusMutation.isPending}
                onClick={() =>
                  statusMutation.mutate({
                    status: pendingStatus,
                    note: statusNote || undefined,
                  })
                }
              >
                {statusMutation.isPending ? 'Saving…' : 'Confirm'}
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setPendingStatus(null);
                  setStatusNote('');
                }}
              >
                Cancel
              </Button>
              {statusMutation.isError && (
                <div className="w-full">
                  <ErrorText
                    error={statusMutation.error}
                    fallback="Could not update"
                  />
                </div>
              )}
            </div>
          )}
          {postingForm && !blockedPosting && (
            <div className="mt-3 space-y-3 rounded-md border border-gray-200 bg-white p-3">
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Posting date" htmlFor="posting-date">
                  <input
                    id="posting-date"
                    type="date"
                    value={postingForm.date}
                    onChange={(e) =>
                      setPostingForm({ ...postingForm, date: e.target.value })
                    }
                    className={inputClass}
                  />
                </Field>
                <div className="sm:col-span-2">
                  <Field
                    label="Reason, and where the right date comes from"
                    htmlFor="posting-reason"
                  >
                    <input
                      id="posting-reason"
                      value={postingForm.reason}
                      maxLength={1000}
                      onChange={(e) =>
                        setPostingForm({
                          ...postingForm,
                          reason: e.target.value,
                        })
                      }
                      className={inputClass}
                    />
                  </Field>
                </div>
              </div>
              <p className="text-xs text-gray-500">
                Moves the client-update schedule; a date already promised to the
                client stays. Unsent e-mail drafts get the new date. The firm
                does not get access again.
              </p>
              {(editedDraftsQuery.data ?? 0) > 0 && (
                <p className="text-xs text-amber-700">
                  An unsent e-mail to this client was edited by hand. Its text
                  stays as it is, and it cannot be sent until someone has
                  checked its dates under “Client e-mails”.
                </p>
              )}
              <div className="flex gap-2">
                <Button
                  variant="primary"
                  disabled={
                    postingMutation.isPending ||
                    !postingForm.date ||
                    !postingForm.reason.trim()
                  }
                  onClick={() => postingMutation.mutate(postingForm)}
                >
                  {postingMutation.isPending
                    ? 'Saving…'
                    : 'Save corrected date'}
                </Button>
                <Button variant="ghost" onClick={() => setPostingForm(null)}>
                  Cancel
                </Button>
              </div>
              {postingMutation.isError && (
                <ErrorText
                  error={postingMutation.error}
                  fallback="Could not save the date"
                />
              )}
            </div>
          )}
          {postingMutation.isSuccess && (
            <p
              className={`mt-2 text-xs ${postingMutation.data.draftsToCheck > 0 ? 'text-amber-700' : 'text-gray-500'}`}
            >
              {`Posting date is now ${formatDate(postingMutation.data.correctedDate)}.`}
              {postingMutation.data.nextClientUpdateDue &&
                ` Next client update: ${formatDate(postingMutation.data.nextClientUpdateDue)}${postingMutation.data.promiseKept ? ' (already promised, unchanged)' : ''}.`}
              {postingMutation.data.draftsToCheck > 0 &&
                ' An edited e-mail draft is blocked until its dates are checked under “Client e-mails”.'}
            </p>
          )}
          {routeForm && !blockedHandling && (
            <div className="mt-3 space-y-3 rounded-md border border-gray-200 bg-white p-3">
              <div className="grid gap-3 sm:grid-cols-3">
                <Field
                  label={isDrv ? 'Submission route' : 'Handling'}
                  htmlFor="route-select"
                >
                  <select
                    id="route-select"
                    value={routeForm.handlingRoute}
                    onChange={(e) =>
                      setRouteForm({
                        ...routeForm,
                        handlingRoute: e.target.value as ClaimHandlingRoute,
                      })
                    }
                    className={inputClass}
                  >
                    {/* Not offered for GPR; the server refuses it too. */}
                    {(!isDrv || currentRoute === 'direct') && (
                      <option value="direct">{routeLabel('direct')}</option>
                    )}
                    <option value="law_firm">{routeLabel('law_firm')}</option>
                  </select>
                </Field>
                {routeForm.handlingRoute === 'law_firm' && (
                  <>
                    <Field label="Payout to" htmlFor="payout-select">
                      <select
                        id="payout-select"
                        value={routeForm.payoutTarget}
                        onChange={(e) =>
                          setRouteForm({
                            ...routeForm,
                            payoutTarget: e.target.value as ClaimPayoutTarget,
                          })
                        }
                        className={inputClass}
                      >
                        <option value="client">Client account</option>
                        <option value="law_firm">Law firm Anderkonto</option>
                      </select>
                    </Field>
                    <Field
                      label="File number (Unser Zeichen)"
                      htmlFor="ref-input"
                    >
                      <input
                        id="ref-input"
                        value={routeForm.lawFirmRef}
                        onChange={(e) =>
                          setRouteForm({
                            ...routeForm,
                            lawFirmRef: e.target.value,
                          })
                        }
                        className={inputClass}
                        placeholder="The firm can set this later"
                      />
                    </Field>
                  </>
                )}
              </div>
              <input
                id="route-note"
                value={routeForm.note}
                onChange={(e) =>
                  setRouteForm({ ...routeForm, note: e.target.value })
                }
                placeholder="Why? (kept in the timeline)"
                className={inputClass}
              />
              <div className="flex gap-2">
                <Button
                  variant="primary"
                  disabled={routingMutation.isPending}
                  onClick={() => routingMutation.mutate(routeForm)}
                >
                  {routingMutation.isPending ? 'Saving…' : 'Save handling'}
                </Button>
                <Button variant="ghost" onClick={() => setRouteForm(null)}>
                  Cancel
                </Button>
              </div>
              {routingMutation.isError && (
                <ErrorText
                  error={routingMutation.error}
                  fallback="Could not save"
                />
              )}
            </div>
          )}
          <SubmissionHoldBanner
            claim={claim}
            onEditRecipient={openRecipientEditor}
            onChanged={invalidate}
          />
          <WithdrawalBanner
            claim={claim}
            withdrawal={withdrawal}
            onChanged={invalidate}
          />
          <ClosedCaseBanner
            claimId={claim.id}
            closedCase={closedCase}
            onChanged={invalidate}
          />
          {regenerateMutation.isError && (
            <div className="mt-2">
              <ErrorText
                error={regenerateMutation.error}
                fallback="Could not regenerate"
              />
            </div>
          )}
          {regenerateMutation.isSuccess &&
            regenerateMutation.data.missingPlaceholders.length > 0 && (
              <p className="mt-2 text-xs text-amber-700">
                Package generated with empty placeholders:{' '}
                {regenerateMutation.data.missingPlaceholders.join(', ')}
              </p>
            )}
          {regenerateMutation.isSuccess &&
            regenerateMutation.data.sentToLettershop && (
              <p className="mt-2 text-xs text-emerald-700">
                Package regenerated and sent to the lettershop.
              </p>
            )}
        </div>

        <ClaimTabBar tab={tab} onSelect={setTab} />

        <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_280px]">
          {/* Main */}
          <div className="min-w-0">
            <ClaimTabPanel tab="overview" open={tab}>
              {/* Stage, open actions, dates and recent events */}
              <ClaimStageCard
                claimId={claim.id}
                isDrv={isDrv}
                submittedAt={claim.submittedAt}
                reviewStatus={claim.reviewStatus}
                releasedAt={claim.lawFirmReleasedAt}
                postedAt={claim.lawFirmSubmittedAt}
                onOpen={setTab}
                wrap={(body) => (
                  <Section title="Stage and dates">{body}</Section>
                )}
              />

              {isDrv && (
                <CaseDatesCard
                  claimId={claim.id}
                  wrap={(body, action) => (
                    <Section id="dates" title="All dates" action={action}>
                      {body}
                    </Section>
                  )}
                />
              )}

              {isDrv && (
                <StaffTasksCard
                  claimId={claim.id}
                  wrap={(body, action) => (
                    <Section id="tasks" title="Tasks" action={action}>
                      {body}
                    </Section>
                  )}
                />
              )}
              {isDrv && (
                <InternalReviewsCard
                  claimId={claim.id}
                  wrap={(body, action) => (
                    <div id="internal-reviews" className="scroll-mt-6">
                      <Section title="Internal reviews" action={action}>
                        {body}
                      </Section>
                    </div>
                  )}
                />
              )}

              <Section
                title="Recent events"
                action={
                  <Button size="sm" onClick={() => setTab('history')}>
                    Full history
                  </Button>
                }
              >
                <TimelineList items={timeline.slice(0, 5)} />
              </Section>
            </ClaimTabPanel>

            <ClaimTabPanel tab="client" open={tab}>
              {/* Contact and identity */}
              <Section
                title={
                  claim.claimType === 'surviving_spouse'
                    ? 'Claim details (surviving spouse, the applicant)'
                    : 'Claim details'
                }
              >
                <dl className="grid gap-x-8 sm:grid-cols-2">
                  <div>
                    <Row
                      label="Claim type"
                      value={
                        claim.claimType
                          ? (CLAIM_TYPE_LABELS[claim.claimType] ??
                            claim.claimType)
                          : null
                      }
                    />
                    <Row
                      label="Salutation"
                      value={
                        claim.salutation === 'herr'
                          ? 'Herr'
                          : claim.salutation === 'frau'
                            ? 'Frau'
                            : null
                      }
                    />
                    <Row
                      label="Date of birth"
                      value={formatDate(claim.dateOfBirth)}
                    />
                    <Row label="Place of birth" value={claim.placeOfBirth} />
                    <Row label="Nationality" value={claim.nationality} />
                    <Row
                      label="Passport"
                      value={
                        claim.passportNumber
                          ? `${claim.passportNumber}${claim.passportExpiryDate ? `, expires ${formatDate(claim.passportExpiryDate)}` : ''}`
                          : null
                      }
                    />
                    <Row
                      label="Institution"
                      value={!isBav ? claim.pensionProvider : null}
                    />
                    <Row
                      label={
                        claim.pensionProvider && !isBav
                          ? 'Membership no.'
                          : 'SV-Nummer'
                      }
                      value={claim.svNummer}
                    />
                  </div>
                  <div>
                    <Row
                      label="Address"
                      value={
                        [
                          claim.currentAddressLine1,
                          claim.currentAddressLine2,
                          [claim.currentPostalCode, claim.currentCity]
                            .filter(Boolean)
                            .join(' '),
                          claim.currentCountry,
                        ]
                          .filter(Boolean)
                          .join(', ') || null
                      }
                    />
                    <Row
                      label="Last German address"
                      value={
                        [
                          claim.germanStreet,
                          [claim.germanPostalCode, claim.germanCity]
                            .filter(Boolean)
                            .join(' '),
                        ]
                          .filter(Boolean)
                          .join(', ') || null
                      }
                    />
                    {!isBav && employers.of === 'applicant' && (
                      <Row label={employers.label} value={employers.value} />
                    )}
                    <Row
                      label="Left Germany"
                      value={formatDate(claim.moveOutDate)}
                    />
                    <Row label="Abmeldung" value={claim.abmeldungMethod} />
                    <Row
                      label="Health insurance"
                      value={
                        claim.healthInsuranceProviderName
                          ? `${claim.healthInsuranceProviderName}${claim.healthInsuranceType ? ` (${claim.healthInsuranceType})` : ''}`
                          : claim.healthInsuranceType
                      }
                    />
                    <Row
                      label="Identity verified"
                      value={
                        claim.identityVerifiedAt
                          ? `${formatDate(claim.identityVerifiedAt)}${claim.certifyingAuthority ? ` by ${claim.certifyingAuthority.replace(/_/g, ' ')}` : ''}`
                          : null
                      }
                    />
                    <Row
                      label="Signature certified by"
                      value={claim.certifyingAuthority?.replace(/_/g, ' ')}
                    />
                    <Row
                      label="ID form certified by"
                      value={claim.identityCertifyingAuthority?.replace(
                        /_/g,
                        ' '
                      )}
                    />
                    <Row
                      label="Terms accepted"
                      value={
                        claim.termsAcceptedAt
                          ? `Version ${claim.termsVersion ?? 'unknown'}, ${formatDate(claim.termsAcceptedAt, true)}${claim.termsAcceptedIp ? ` from ${claim.termsAcceptedIp}` : ''}`
                          : null
                      }
                    />
                  </div>
                </dl>
              </Section>

              {claim.claimType === 'surviving_spouse' && (
                <LateSpouseCard
                  claimId={claim.id}
                  employers={employers}
                  version={claim.updatedAt}
                  restrictedDocuments={restrictedDocuments}
                  onPreview={setViewer}
                  wrap={(body) => (
                    <Section title="Late spouse (insured person)">
                      {body}
                    </Section>
                  )}
                />
              )}

              <ClientDetailsCard
                claimId={claim.id}
                wrap={(body) => (
                  <Section title="Client details">
                    <ClosedCaseLock control="clientDetails" note>
                      {body}
                    </ClosedCaseLock>
                  </Section>
                )}
                onChanged={invalidate}
              />

              {isDrv && claim.status !== 'draft' && (
                <IdentityCorrectionCard
                  claimId={claim.id}
                  clientName={name}
                  claimRef={claim.id.slice(0, 8)}
                  onChanged={invalidate}
                  wrap={(body) => (
                    <Section id="identity" title="Correct client details">
                      <ClosedCaseLock control="identity" note>
                        {body}
                      </ClosedCaseLock>
                    </Section>
                  )}
                />
              )}

              <PartnerAttributionCard
                claimId={claim.id}
                wrap={(body, action) => (
                  <Section id="partner" title="Partner" action={action}>
                    {body}
                  </Section>
                )}
              />
              {isDrv && (
                <FriendReferralCard
                  claimId={claim.id}
                  wrap={(body) => (
                    <Section id="friend-referral" title="Friend referral">
                      {body}
                    </Section>
                  )}
                />
              )}

              {isDrv && (
                <PrivacyRequestsCard
                  record="claim"
                  recordId={claim.id}
                  wrap={(body, action) => (
                    <Section
                      id="privacy"
                      title="Privacy requests"
                      action={action}
                    >
                      {body}
                    </Section>
                  )}
                />
              )}
            </ClaimTabPanel>

            <ClaimTabPanel tab="documents" open={tab}>
              {/* The check, files, document requests, pack data and previews */}
              {isDrv && claim.status !== 'draft' && (
                <EligibilityCard
                  claimId={claim.id}
                  onChanged={invalidate}
                  wrap={(body, action) => (
                    <Section
                      id="eligibility"
                      title="Eligibility"
                      action={action}
                    >
                      {body}
                    </Section>
                  )}
                />
              )}

              {isDrv && (
                <ClientRequestsCard
                  claimId={claim.id}
                  wrap={(body, action) => (
                    <div id="client-requests" className="scroll-mt-6">
                      <Section title="Requests to the client" action={action}>
                        {body}
                      </Section>
                    </div>
                  )}
                />
              )}
              {isDrv && (
                <DocumentDispatchCard
                  claimId={claim.id}
                  wrap={(body, action) => (
                    <div id="forwarded" className="scroll-mt-6">
                      <Section
                        title="Forwarded to the pension office"
                        action={action}
                      >
                        {body}
                      </Section>
                    </div>
                  )}
                />
              )}
              <OrderCard
                claimId={claim.id}
                claimName={name}
                wrap={(body) => (
                  <Section id="order" title="Order and uploads">
                    {body}
                  </Section>
                )}
                onPreview={setViewer}
                onChanged={invalidate}
              />
              {isDrv && claim.status !== 'draft' && (
                <IdentityStepCard
                  claimId={claim.id}
                  wrap={(body) => (
                    <Section id="identity" title="Identity step">
                      {body}
                    </Section>
                  )}
                  onChanged={invalidate}
                />
              )}
              {isDrv && claim.status !== 'draft' && (
                <DocumentRemindersCard
                  claimId={claim.id}
                  wrap={(body) => (
                    <Section id="document-reminders" title="Document reminders">
                      {body}
                    </Section>
                  )}
                  onChanged={invalidate}
                />
              )}
              <ClaimReviewCard
                claimId={claim.id}
                claimName={name}
                wrap={(body) => (
                  <Section id="review" title="ATLAES check before the law firm">
                    <ClosedCaseLock control="review" note>
                      {body}
                    </ClosedCaseLock>
                  </Section>
                )}
                onPreview={setViewer}
                onChanged={invalidate}
              />

              {isDrv && claim.status !== 'draft' && (
                <PaperOriginalsCard
                  claimId={claim.id}
                  wrap={(body) => (
                    <Section id="paper-originals" title="Paper originals">
                      {body}
                    </Section>
                  )}
                  onChanged={invalidate}
                />
              )}

              {isDrv && claim.status !== 'draft' && (
                <DocumentSigningCard
                  claimId={claim.id}
                  onChanged={invalidate}
                  wrap={(body) => (
                    <Section id="sign-again" title="Sign again">
                      <ClosedCaseLock control="documentSigning" note>
                        {body}
                      </ClosedCaseLock>
                    </Section>
                  )}
                />
              )}
              {isLawFirmClaim && isDrv && (
                <CorrectionHoldCard
                  claimId={claim.id}
                  onChanged={invalidate}
                  wrap={(body) => (
                    <Section id="correction-hold" title="Hold for a correction">
                      <ClosedCaseLock control="correctionHold" note>
                        {body}
                      </ClosedCaseLock>
                    </Section>
                  )}
                />
              )}

              {isLawFirmClaim && (
                <PackVersionsCard
                  claimId={claim.id}
                  wrap={(body) => (
                    <Section id="pack-versions" title="Submission packs">
                      {body}
                    </Section>
                  )}
                />
              )}

              {isDrv && (
                <AccountFilesCard
                  claimId={claim.id}
                  wrap={(body) => (
                    <Section
                      id="account-files"
                      title="Files in the client’s account"
                    >
                      {body}
                    </Section>
                  )}
                  onPreview={setViewer}
                  onChanged={invalidate}
                />
              )}
              <Section id="claim-documents" title="Documents">
                {!claim.pdfS3Key &&
                documents.length === 0 &&
                correspondenceFiles.length === 0 ? (
                  <p className="text-sm text-gray-400">No files yet.</p>
                ) : (
                  <Table minWidth={560}>
                    <TableHead>
                      <Th>File</Th>
                      <Th>Type</Th>
                      <Th>Added</Th>
                      <Th align="right"></Th>
                    </TableHead>
                    <TableBody>
                      {claim.pdfS3Key && (
                        <tr>
                          <Td>
                            <span className="text-gray-900">
                              Letter package
                            </span>
                          </Td>
                          <Td className="text-gray-600">
                            {isBav
                              ? 'bAV Abfindung package'
                              : isDrv
                                ? 'DRV submission pack'
                                : 'VBL package'}
                          </Td>
                          <Td className="tabular-nums text-gray-600">
                            {formatDate(claim.updatedAt)}
                          </Td>
                          <Td align="right">
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() =>
                                setViewer({
                                  title: 'Letter package',
                                  subtitle: name,
                                  fileType: 'application/pdf',
                                  load: () => getPackageDownloadUrl(id),
                                })
                              }
                            >
                              <Eye className="h-3.5 w-3.5" />
                              Preview
                            </Button>
                          </Td>
                        </tr>
                      )}
                      {documents.map((doc) => (
                        <tr key={doc.id}>
                          <Td nowrap={false}>
                            <span className="text-gray-900">
                              {doc.document?.fileName ?? 'file'}
                            </span>
                          </Td>
                          <Td className="text-gray-600">
                            {ROLE_LABELS[doc.documentRole] ??
                              doc.documentRole.replace(/_/g, ' ')}
                          </Td>
                          <Td className="tabular-nums text-gray-600">
                            {formatDate(doc.createdAt)}
                          </Td>
                          <Td align="right">
                            {doc.restricted ? (
                              <span className="text-xs text-gray-500">
                                Restricted
                              </span>
                            ) : (
                              doc.document && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() =>
                                    setViewer({
                                      title: doc.document!.fileName,
                                      subtitle:
                                        ROLE_LABELS[doc.documentRole] ??
                                        doc.documentRole,
                                      fileType: doc.document!.fileType,
                                      load: () =>
                                        getDocumentDownloadUrl(
                                          id,
                                          doc.document!.id
                                        ),
                                    })
                                  }
                                >
                                  <Eye className="h-3.5 w-3.5" />
                                  Preview
                                </Button>
                              )
                            )}
                          </Td>
                        </tr>
                      ))}
                      {correspondenceFiles.map((c) => (
                        <tr key={c.id}>
                          <Td nowrap={false}>
                            <span className="text-gray-900">
                              {c.document!.fileName}
                            </span>
                            {c.note && (
                              <span className="block text-xs text-gray-500">
                                {c.note}
                              </span>
                            )}
                          </Td>
                          <Td className="text-gray-600">
                            From provider via law firm
                            {c.receivedDate
                              ? ` · received ${formatDate(c.receivedDate)}`
                              : ''}
                          </Td>
                          <Td className="tabular-nums text-gray-600">
                            {formatDate(c.createdAt)}
                          </Td>
                          <Td align="right">
                            {blockedPackage &&
                            ['package_out', 'copy_out'].includes(
                              c.direction
                            ) ? (
                              <span className="text-xs text-gray-500">
                                Restricted
                              </span>
                            ) : (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() =>
                                  setViewer({
                                    title: c.document!.fileName,
                                    subtitle: `From the provider · ${formatBytes(c.document!.fileSize)}`,
                                    fileType: c.document!.fileType,
                                    load: () =>
                                      getCorrespondenceDownloadUrl(id, c.id),
                                  })
                                }
                              >
                                <Eye className="h-3.5 w-3.5" />
                                Preview
                              </Button>
                            )}
                          </Td>
                        </tr>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </Section>

              {isBav && (
                <BavLetterSettingsCard
                  claimId={claim.id}
                  version={claim.updatedAt}
                  onChanged={invalidate}
                />
              )}

              {isBav && (
                <Section
                  title="bAV intake"
                  action={
                    !editingRecipient && (
                      <Button size="sm" onClick={openRecipientEditor}>
                        Edit recipient
                      </Button>
                    )
                  }
                >
                  {editingRecipient && (
                    <BavRecipientEditor
                      claim={claim}
                      onClose={() => setEditingRecipient(false)}
                      onSaved={invalidate}
                    />
                  )}
                  <dl className="grid gap-x-8 sm:grid-cols-2">
                    <div>
                      <Row
                        label="Route"
                        value={
                          claim.drvRefundReceived === true
                            ? 'A · DRV refund granted (§ 3 Abs. 3)'
                            : claim.drvRefundReceived === false
                              ? 'B · small entitlement (§ 3 Abs. 2)'
                              : null
                        }
                      />
                      <Row label="Employer" value={claim.employerName} />
                      <Row
                        label="Employment ended"
                        value={formatDate(claim.employmentEndDate)}
                      />
                      <Row
                        label="Personnel no."
                        value={claim.employerPersonnelNumber}
                      />
                      <Row label="Provider" value={claim.bavProviderName} />
                      <Row
                        label="Durchführungsweg"
                        value={claim.bavDurchfuehrungsweg}
                      />
                      <Row
                        label={
                          claim.bavContractReferenceLabel || 'Contract ref.'
                        }
                        value={claim.bavContractReference}
                      />
                    </div>
                    <div>
                      <Row label="DRV office" value={claim.drvOffice} />
                      <Row
                        label="DRV decision"
                        value={formatDate(claim.drvDecisionDate)}
                      />
                      <Row
                        label="Statement"
                        value={
                          claim.bavStatementType
                            ? `${claim.bavStatementType}${claim.bavStatementDate ? `, ${formatDate(claim.bavStatementDate)}` : ''}`
                            : null
                        }
                      />
                      <Row
                        label="Benefit"
                        value={
                          claim.bavBenefitAmount
                            ? `€${claim.bavBenefitAmount} (${claim.bavBenefitForm ?? 'unknown'})`
                            : null
                        }
                      />
                      <Row
                        label="Addressee"
                        value={
                          claim.bavRecipientName
                            ? `${claim.bavAddresseeType === 'employer' ? 'Employer' : 'Provider'}: ${claim.bavRecipientName}${claim.bavRecipientDepartment ? `, ${claim.bavRecipientDepartment}` : ''}`
                            : null
                        }
                      />
                      <Row
                        label="Address"
                        value={
                          [
                            claim.bavRecipientStreet,
                            [
                              claim.bavRecipientPostalCode,
                              claim.bavRecipientCity,
                            ]
                              .filter(Boolean)
                              .join(' '),
                            claim.bavRecipientCountry,
                          ]
                            .filter(Boolean)
                            .join(', ') || (
                            <span className="text-amber-700">missing</span>
                          )
                        }
                      />
                      <Row
                        label="Their reference"
                        value={claim.bavRecipientRef}
                      />
                      <Row label="Tax ID" value={claim.taxId} />
                      <Row
                        label="Health insurance ended"
                        value={formatDate(claim.healthInsuranceEndDate)}
                      />
                    </div>
                  </dl>
                </Section>
              )}

              {isStage && (
                <Section title="Stage employment">
                  <dl className="grid gap-x-8 sm:grid-cols-2">
                    <div>
                      <Row label="Institution" value={claim.pensionProvider} />
                      <Row
                        label="Membership no."
                        value={
                          claim.svNummer ?? (
                            <span className="text-amber-700">missing</span>
                          )
                        }
                      />
                      <Row label="Stage / orchestra" value={stage.stageName} />
                      <Row label="Role" value={stage.rolePosition} />
                      <Row
                        label="Employment ended"
                        value={
                          stage.employmentEndDate
                            ? formatDate(stage.employmentEndDate)
                            : null
                        }
                      />
                    </div>
                    <div>
                      <Row
                        label="Stopped for good"
                        value={stage.permanentlyStopped}
                      />
                      <Row
                        label="Reason for leaving"
                        value={
                          stage.reasonForLeaving
                            ? `${STAGE_REASON_LABELS[stage.reasonForLeaving] ?? stage.reasonForLeaving}${stage.reasonForLeavingOther ? `: ${stage.reasonForLeavingOther}` : ''}`
                            : null
                        }
                      />
                      <Row
                        label="Current occupation"
                        value={stage.currentOccupation}
                      />
                      <Row
                        label="Unable to work (health)"
                        value={stage.unableToWorkHealth}
                      />
                    </div>
                  </dl>
                </Section>
              )}

              <DrvPackDataCard
                claimId={claim.id}
                wrap={(body) => (
                  <Section title="DRV pack data">
                    <ClosedCaseLock control="packData" note>
                      {body}
                    </ClosedCaseLock>
                  </Section>
                )}
                onChanged={invalidate}
              />

              <V0901AnswersCard
                claimId={claim.id}
                wrap={(body) => (
                  <Section title="V0901 answers (5.1, 6.1, 6.3, 8.1)">
                    <ClosedCaseLock control="v0901" note>
                      {body}
                    </ClosedCaseLock>
                  </Section>
                )}
              />

              <DirectSubmissionCard
                claimId={claim.id}
                wrap={(body) => (
                  <Section title="Direct client submission">
                    <ClosedCaseLock control="directSubmission" note>
                      {body}
                    </ClosedCaseLock>
                  </Section>
                )}
                onPreview={setViewer}
                onChanged={invalidate}
              />
            </ClaimTabPanel>

            <ClaimTabPanel tab="communication" open={tab}>
              {/* Client updates, client letters, call log and office contact */}
              {isDrv && (
                <Section title="Pension office calls">
                  <p className="text-sm text-gray-600">
                    <Link
                      href={`/calls?claim=${claim.id}`}
                      className="font-medium text-brand-dark hover:underline"
                    >
                      Open the calls of this claim
                    </Link>{' '}
                    to log a call, see earlier ones and the contact at the
                    office.
                  </p>
                </Section>
              )}
              {isDrv && claim.status !== 'draft' && (
                <RejectionCard
                  claimId={claim.id}
                  onChanged={invalidate}
                  wrap={(body, action) => (
                    <Section
                      id="rejection"
                      title="DRV rejection"
                      action={action}
                    >
                      {body}
                    </Section>
                  )}
                />
              )}
              {isDrv && claim.status !== 'draft' && (
                <ComplaintCard
                  claimId={claim.id}
                  onChanged={invalidate}
                  wrap={(body, action) => (
                    <Section
                      id="complaints"
                      title="Complaints to the pension office"
                      action={action}
                    >
                      {body}
                    </Section>
                  )}
                />
              )}
              {isDrv && claim.status !== 'draft' && (
                <RefilingCard
                  claimId={claim.id}
                  onChanged={invalidate}
                  wrap={(body) => (
                    <Section id="refiling" title="Applications to the DRV">
                      {body}
                    </Section>
                  )}
                />
              )}
              {isDrv && (
                <ClaimLettersCard
                  claimId={claim.id}
                  onPreview={setViewer}
                  wrap={(body, action) => (
                    <Section
                      id="client-files"
                      title="From the client and the pension office"
                      action={action}
                    >
                      {body}
                    </Section>
                  )}
                />
              )}
              <ClientEmailsCard
                claimId={claim.id}
                firstName={claim.firstName ?? userInfo?.firstName ?? null}
                onSent={invalidate}
                wrap={(body, action) => (
                  <Section
                    id="client-emails"
                    title="Client e-mails"
                    action={action}
                  >
                    {body}
                  </Section>
                )}
              />
            </ClaimTabPanel>

            <ClaimTabPanel tab="payout" open={tab}>
              {/* Decision, payouts, surcharge and bank details */}
              {!isBav && (
                <EscrowPayoutCard
                  claimId={claim.id}
                  openRelease={openRelease}
                  wrap={(body) => (
                    <Section id="payout" title="Escrow payout">
                      {body}
                    </Section>
                  )}
                />
              )}

              {isDrv && (
                <PayoutCustomerPanel
                  claimId={claim.id}
                  clientName={[claim.firstName, claim.lastName]
                    .filter(Boolean)
                    .join(' ')}
                  onChanged={invalidate}
                  wrap={(body) => (
                    <Section title="Payout customer">{body}</Section>
                  )}
                />
              )}

              {isDrv && (
                <DeregistrationSurchargeCard
                  claimId={claim.id}
                  wrap={(body) => (
                    <Section title="Deregistration surcharge">
                      <ClosedCaseLock control="surcharge" note>
                        {body}
                      </ClosedCaseLock>
                    </Section>
                  )}
                />
              )}

              <Section title="Bank and payment">
                {claim.eurAccountRequest && (
                  <p className="mb-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    Asked us to open a free EUR account
                    {claim.eurAccountRequest.consent
                      ? ' (consent given)'
                      : ' (no consent recorded)'}{' '}
                    · phone {claim.eurAccountRequest.phone}
                    {claim.eurAccountRequest.requestedAt
                      ? ` · requested ${formatDate(claim.eurAccountRequest.requestedAt, true)}`
                      : ''}
                  </p>
                )}
                <dl className="grid gap-x-8 sm:grid-cols-2">
                  <div>
                    <Row
                      label="Account holder"
                      value={claim.accountHolderName}
                    />
                    <Row label="Bank" value={claim.bankName} />
                    <Row label="IBAN" value={maskIban(claim.iban)} />
                    <Row label="BIC" value={claim.swiftBic} />
                    <Row label="Currency" value={claim.preferredCurrency} />
                  </div>
                  <div>
                    <Row
                      label="Payment"
                      value={
                        claim.paymentStatus ? (
                          <StatusDot
                            tone={
                              claim.paymentStatus === 'paid'
                                ? 'good'
                                : claim.paymentStatus === 'failed'
                                  ? 'bad'
                                  : 'wait'
                            }
                          >
                            {claim.paymentStatus}
                          </StatusDot>
                        ) : null
                      }
                    />
                    <Row label="Paid" value={formatDate(claim.paidAt, true)} />
                    <Row
                      label="Service fee"
                      value={claim.serviceFee ? `€${claim.serviceFee}` : null}
                    />
                    <Row
                      label="Stripe"
                      value={
                        claim.stripePaymentId ? (
                          <a
                            className="underline"
                            href={`https://dashboard.stripe.com/payments/${claim.stripePaymentId}`}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {claim.stripePaymentId}
                          </a>
                        ) : null
                      }
                    />
                    <Row
                      label="Deregistration service"
                      value={
                        claim.deregistrationServiceRequested
                          ? 'requested'
                          : null
                      }
                    />
                  </div>
                </dl>
              </Section>
            </ClaimTabPanel>

            <ClaimTabPanel tab="history" open={tab}>
              <ContactHistoryCard
                claimId={claim.id}
                wrap={(body) => (
                  <Section
                    id="contact-history"
                    title="Contact history of this client"
                  >
                    {body}
                  </Section>
                )}
              />
              {/* The full chronology */}
              <Section
                title="Timeline"
                action={
                  !composing && (
                    <Button size="sm" onClick={() => setComposing(true)}>
                      <MessageSquare className="h-3.5 w-3.5" />
                      Add note
                    </Button>
                  )
                }
              >
                {composing && (
                  <div className="mb-4 rounded-md border border-gray-200 bg-white p-3">
                    <textarea
                      id="claim-note"
                      value={newNote}
                      onChange={(e) => setNewNote(e.target.value)}
                      placeholder="Note for the team…"
                      rows={3}
                      className={inputClass}
                      autoFocus
                    />
                    <div className="mt-2 flex gap-2">
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={!newNote.trim() || noteMutation.isPending}
                        onClick={() => noteMutation.mutate(newNote.trim())}
                      >
                        Add note
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setComposing(false);
                          setNewNote('');
                        }}
                      >
                        Cancel
                      </Button>
                    </div>
                    {noteMutation.isError && (
                      <ErrorText
                        error={noteMutation.error}
                        fallback="Could not add the note"
                      />
                    )}
                  </div>
                )}
                <TimelineList items={timeline} />
              </Section>
              {isDrv && <CustomerViewLog claimId={claim.id} />}
            </ClaimTabPanel>
          </div>

          {/* Details rail */}
          <aside className="space-y-4 lg:sticky lg:top-6 lg:self-start">
            <RailGroup title="Details">
              <RailRow label="Claim ID" value={<CopyId id={claim.id} />} />
              <RailRow
                label="Product"
                value={
                  <Pill tone={isBav ? 'brand' : isDrv ? 'info' : 'neutral'}>
                    {CASE_TYPE_LABELS[claim.caseType]}
                  </Pill>
                }
              />
              <RailRow
                label="Status"
                value={
                  <StatusDot
                    tone={CLAIM_STATUS_TONE[claim.status] ?? 'neutral'}
                  >
                    {CLAIM_STATUS_LABEL[claim.status] ?? claim.status}
                  </StatusDot>
                }
              />
              <RailRow
                label="On hold"
                value={
                  claim.submissionHold ? (
                    <span className="text-amber-700">
                      {claim.submissionHold.replace(/_/g, ' ')}
                    </span>
                  ) : null
                }
              />
              <RailRow
                label="Workflow step"
                value={claim.workflowState.replace(/_/g, ' ')}
              />
              <RailRow
                label="Created"
                value={formatDate(claim.createdAt, true)}
              />
              <RailRow
                label="Last updated"
                value={formatDate(claim.updatedAt, true)}
              />
            </RailGroup>

            <RailGroup title="Handling">
              <RailRow
                label={isDrv ? 'Submission route' : 'Route'}
                value={routeLabel(currentRoute)}
              />
              {currentRoute === 'law_firm' ? (
                <>
                  <RailRow
                    label="Firm case state"
                    value={CASE_STATE_LABELS[claim.lawFirmCaseState ?? 'new']}
                  />
                  <RailRow
                    label="File number"
                    value={
                      claim.lawFirmRef ?? (
                        <span className="text-amber-700">not set yet</span>
                      )
                    }
                  />
                  <RailRow
                    label="Payout to"
                    value={
                      claim.payoutTarget === 'law_firm'
                        ? 'Anderkonto'
                        : 'Client account'
                    }
                  />
                  <RailRow
                    label="Assigned"
                    value={formatDate(claim.lawFirmAssignedAt, true)}
                  />
                  <RailRow
                    label="Released"
                    value={
                      claim.lawFirmReleasedAt ? (
                        formatDate(claim.lawFirmReleasedAt, true)
                      ) : claim.lawFirmId ? (
                        <span className="text-amber-700">not yet</span>
                      ) : null
                    }
                  />
                  <RailRow label="Firm sees it" value={firmVisibility} />
                  <RailRow
                    label="Downloaded"
                    value={formatDate(claim.lawFirmDownloadedAt, true)}
                  />
                  <RailRow
                    label="Sent to provider"
                    value={
                      claim.lawFirmSubmittedAt
                        ? `${formatDate(claim.lawFirmSubmittedAt)}${claim.lawFirmSubmissionChannel ? ` by ${claim.lawFirmSubmissionChannel}` : ''}`
                        : null
                    }
                  />
                  <RailRow
                    label="Response"
                    value={formatDate(claim.lawFirmResponseAt)}
                  />
                  <RailRow
                    label="Closed"
                    value={formatDate(claim.lawFirmClosedAt)}
                  />
                  {!claim.lawFirmId && (
                    <RailRow
                      label="Warning"
                      value={
                        <span className="text-amber-700">
                          Not assigned to a firm
                        </span>
                      }
                    />
                  )}
                </>
              ) : (
                <>
                  <RailRow
                    label="Lettershop job"
                    value={claim.lettershopSubmissionId}
                  />
                  <RailRow
                    label="Package"
                    value={claim.pdfS3Key ? 'generated' : 'not generated'}
                  />
                </>
              )}
              <RailRow
                label="Set"
                value={
                  claim.handlingRouteSetAt
                    ? formatDate(claim.handlingRouteSetAt, true)
                    : 'default, not set by ops'
                }
              />
            </RailGroup>

            <RailGroup title="Claimant">
              <RailRow label="Name" value={name} />
              <RailRow label="Email" value={userInfo?.email} />
              <RailRow
                label="Account"
                value={
                  userInfo?.firstName || userInfo?.lastName
                    ? `${userInfo?.firstName ?? ''} ${userInfo?.lastName ?? ''}`.trim()
                    : null
                }
              />
              <RailRow label="Country" value={claim.currentCountry} />
            </RailGroup>
          </aside>
        </div>

        <DocumentViewer doc={viewer} onClose={() => setViewer(null)} />
      </div>
    </ClosedCaseProvider>
  );
}
