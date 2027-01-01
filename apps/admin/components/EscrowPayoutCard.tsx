'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { overrideText } from '@/lib/funds-received-rules';
import {
  clearReleaseDestination,
  clearReleaseReview,
  cancelRelease,
  inviteAnyway,
  createReleaseInvoice,
  settleLexwareDocument,
  type OpenLexwareDocument,
  downloadTransferMateCsv,
  getEscrow,
  matchRelease,
  publishDecision,
  rejectDecisionUpload,
  recordOnwardTransfer,
  resolvePayoutTask,
  saveDecisionDeadline,
  setContactPause,
  setDecisionDirect,
  setExpectedArrival,
  setPayoutHold,
  setReleasePriority,
  setTransferPlan,
  type DecisionRecipient,
  type EscrowDecision,
  type EscrowRelease,
  type EscrowTransfer,
  type WaitingDecision,
} from '@/lib/escrow-payout-api';
import { DecisionFromFile } from '@/components/DecisionFromFile';
import {
  findingsMissing,
  NO_DATE,
  openFindings,
} from '@/lib/decision-check-rules';
import {
  isNotADecision,
  needsConflictReason,
  needsDecisionConfirmation,
} from '@/lib/letters-api';
import {
  DecisionOverride,
  OVERRIDE_REASON_MIN,
} from '@/components/DecisionOverride';
import { METHOD_NAMES } from '@/lib/payout-detail-rules';
import { getClaimDetail } from '@/lib/admin-api';
import {
  ENDED_CLIENT_TEXT,
  releaseStatus,
  waitsForInvoice,
} from '@/lib/release-status';
import { DecisionAmount } from './DecisionAmount';
import { DecisionPeriods, DecisionReports } from './DecisionReview';
import { releaseAnchor } from '@/lib/claim-tabs';
import { ClosedCaseLock } from '@/components/ClosedCaseLock';
import { ManagerOnly } from './ManagerOnly';
import { PayoutWithdrawalHold } from './PayoutWithdrawalHold';
import { PayoutReleaseDetail } from './PayoutReleaseDetail';
import { mayComplete, taskNoteHint } from '@/lib/payout-task-rules';
import { useCan } from '@/contexts/AuthContext';
import { ReviewInvitationPanel } from './ReviewInvitationPanel';
import {
  DelayNote,
  TransferProgress,
  WithdrawalStop,
} from './TransferProgress';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

export const TEMPLATE_LABELS: Record<string, string> = {
  E1R: 'E1R payout invitation (decision matched)',
  E1P: 'E1P payout invitation (payout customer)',
  E2G: 'E2G first payout reminder',
  E2R: 'E2R payout reminder',
  E1A: 'E1A review + release invitation',
  E1B: 'E1B review only (late decision)',
  E1C: 'E1C release invitation',
  E2A: 'E2A review reminder',
  E2B: 'E2B release reminder',
  E2C: 'E2C combined reminder',
  EM: 'EM decision request',
  E3: 'E3 payout queued',
  E3R: 'E3R instruction received',
  ED: 'ED delay update',
  E4D: 'E4D transfer on its way',
  E4R: 'E4R payment confirmation available',
  E4A: 'E4A payment sent',
  E4B: 'E4B SummitFX payment sent',
  E5: 'E5 arrival check',
  E5R: 'E5R review invitation',
  CONT: '“You can continue with your payout”',
};

const ROUTE_LABEL = METHOD_NAMES;

/**
 * Claim page: escrow payout controls. Payout hold and contact pause,
 * verification of a client-uploaded decision, the onward TransferMate
 * transfer (E4B) or the expected arrival of a direct payment (E5),
 * payout tasks and the e-mail log.
 */
export function EscrowPayoutCard({
  claimId,
  openRelease = null,
  wrap,
}: {
  claimId: string;
  /** The payout a link asked for: marked, or said that it is not here. */
  openRelease?: string | null;
  wrap: (body: React.ReactNode) => React.ReactNode;
}) {
  const queryClient = useQueryClient();
  const key = ['admin-escrow-payout', claimId];
  const state = useQuery({ queryKey: key, queryFn: () => getEscrow(claimId) });
  const refresh = () => {
    // A payout alert is also a staff task on this page.
    queryClient.invalidateQueries({ queryKey: ['staff-tasks'] });
    queryClient.invalidateQueries({
      queryKey: ['admin-payout-detail', claimId],
    });
    return queryClient.invalidateQueries({ queryKey: key });
  };
  const act = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSuccess: refresh,
  });

  const [holdReason, setHoldReason] = useState('');
  const [pauseReason, setPauseReason] = useState('');
  const [pauseUntil, setPauseUntil] = useState('');
  const [taskNote, setTaskNote] = useState<Record<string, string>>({});

  if (state.isLoading) return wrap(<Spinner />);
  if (state.isError || !state.data)
    return wrap(
      <ErrorText error={state.error} fallback="Could not load escrow payout" />
    );
  const s = state.data;
  const openTasks = s.tasks.filter((t) => t.status === 'open');

  return wrap(
    <div className="space-y-5 text-sm">
      {openRelease &&
        !(s.releases ?? []).some((r) => r.releaseId === openRelease) && (
          <p className="text-sm text-amber-700">
            The payout of this link is not on this claim any more.
          </p>
        )}
      {/* Hold */}
      <div className="space-y-2">
        <StatusDot tone={s.hold ? 'bad' : 'good'}>
          {s.hold ? `Payout on hold: ${s.hold.reason ?? ''}` : 'No payout hold'}
        </StatusDot>
        {s.hold?.at && (
          <p className="text-xs text-gray-500">
            since {formatDate(s.hold.at, true)} · blocks the release invitation,
            reminders and signing
          </p>
        )}
        <ClosedCaseLock control="payoutHold">
          <div className="flex flex-wrap items-end gap-2">
            {!s.hold && (
              <div className="min-w-[16rem] flex-1">
                <Field label="Hold reason" htmlFor="hold-reason">
                  <input
                    id="hold-reason"
                    value={holdReason}
                    onChange={(e) => setHoldReason(e.target.value)}
                    maxLength={1000}
                    placeholder="e.g. identity check, dispute, legal question"
                    className={inputClass}
                  />
                </Field>
              </div>
            )}
            {s.hold ? (
              <ManagerOnly
                capability="payout_hold.release"
                text="Only a manager can lift the hold."
              >
                <Button
                  disabled={act.isPending}
                  onClick={() => act.mutate(() => setPayoutHold(claimId, null))}
                >
                  Lift hold
                </Button>
              </ManagerOnly>
            ) : (
              <Button
                variant="danger"
                disabled={act.isPending || !holdReason.trim()}
                onClick={() =>
                  act.mutate(async () => {
                    await setPayoutHold(claimId, holdReason);
                    setHoldReason('');
                  })
                }
              >
                Put payout on hold
              </Button>
            )}
          </div>
        </ClosedCaseLock>
      </div>

      {/* Contact pause */}
      <div className="space-y-2">
        <StatusDot tone={s.contactPause ? 'wait' : 'neutral'}>
          {s.contactPause
            ? `Contact paused: ${s.contactPause.reason ?? ''}${
                s.contactPause.nextContactDate
                  ? ` · next contact ${formatDate(s.contactPause.nextContactDate)}`
                  : ''
              }`
            : 'Routine reminders active'}
        </StatusDot>
        <p className="text-xs text-gray-500">
          A pause stops routine payout reminders only; internal deadline alerts
          and payment confirmations still go out.
        </p>
        <div className="flex flex-wrap items-end gap-2">
          {!s.contactPause && (
            <>
              <div className="min-w-[14rem] flex-1">
                <Field label="Reason" htmlFor="pause-reason">
                  <input
                    id="pause-reason"
                    value={pauseReason}
                    onChange={(e) => setPauseReason(e.target.value)}
                    maxLength={1000}
                    placeholder="e.g. travelling until December"
                    className={inputClass}
                  />
                </Field>
              </div>
              <Field label="Next contact" htmlFor="pause-until">
                <input
                  id="pause-until"
                  type="date"
                  min={s.today}
                  value={pauseUntil}
                  onChange={(e) => setPauseUntil(e.target.value)}
                  className={inputClass}
                />
              </Field>
            </>
          )}
          <Button
            disabled={act.isPending || (!s.contactPause && !pauseReason.trim())}
            onClick={() =>
              act.mutate(async () => {
                await setContactPause(
                  claimId,
                  s.contactPause
                    ? null
                    : {
                        reason: pauseReason,
                        nextContactDate: pauseUntil || null,
                      }
                );
                setPauseReason('');
                setPauseUntil('');
              })
            }
          >
            {s.contactPause ? 'Resume contact' : 'Pause contact'}
          </Button>
        </div>
      </div>

      {/* Decision */}
      <ClosedCaseLock control="payoutDecision">
        <div className="space-y-2">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={!!s.decisionDirectToClientAt}
              disabled={act.isPending}
              onChange={(e) =>
                act.mutate(() => setDecisionDirect(claimId, e.target.checked))
              }
            />
            {s.readinessGated
              ? 'The decision went to the client directly (no automatic e-mail: ask the client for a copy)'
              : 'The decision went to the client directly (sends the decision request EM now)'}
          </label>
          {s.decisionNotReceivedAt && (
            <p className="text-xs text-amber-700">
              Client reported on {formatDate(s.decisionNotReceivedAt, true)}{' '}
              that the decision has not arrived.
            </p>
          )}
          {s.pendingUploads.map((u) => (
            <PublishUpload
              key={u.decisionId}
              claimId={claimId}
              today={s.today}
              upload={u}
              withDeadline={s.readinessGated}
              onDone={refresh}
            />
          ))}
          {s.pendingUploads.length === 0 && s.decisionFiles.length > 0 && (
            <DecisionFromFile
              claimId={claimId}
              today={s.today}
              files={s.decisionFiles}
              onDone={refresh}
            />
          )}
          {s.decision?.formalDeadline && (
            <DecisionDeadline
              key={`${s.decision.decisionId}:${s.decision.deadlineVerifiedAt}`}
              claimId={claimId}
              today={s.today}
              decision={s.decision}
              onDone={refresh}
            />
          )}
          {s.decision && (
            <DecisionAmount
              key={`${s.decision.decisionId}:${s.decision.refundAmountEur}:${JSON.stringify(s.decision.award)}`}
              claimId={claimId}
              decision={s.decision}
              waiting={
                (s.releases ?? []).find(
                  (r) => r.status === 'open' && !r.readiness.matchedAt
                )?.readiness ?? null
              }
              onDone={refresh}
            />
          )}
          {(s.zeroedAwards ?? []).map((z) => (
            <p key={z.decisionId} className="text-sm text-amber-700">
              The amount of the decision{' '}
              {z.decisionDate
                ? `of ${formatDate(z.decisionDate)}`
                : 'without a date'}{' '}
              was set from{' '}
              {z.formerEur === null
                ? 'no amount'
                : `€${z.formerEur.toFixed(2)}`}{' '}
              to 0.00 by {z.by ?? 'an unknown person'}
              {z.at ? ` on ${formatDate(z.at)}` : ''}. No money is awaited for
              it. Check this before you mark the claim completed.
            </p>
          ))}
          {(s.openAwards ?? []).map((d) => (
            <div key={`${d.decisionId}:${d.refundAmountEur}`}>
              <p className="mb-2 text-sm text-gray-700">
                Earlier decision{' '}
                {d.decisionDate
                  ? `of ${formatDate(d.decisionDate)}`
                  : 'without a date'}
                :{' '}
                {d.missingEur === null
                  ? 'its amount is not clear, and no payout covers it.'
                  : `€${d.missingEur.toFixed(2)} are not paid out.`}{' '}
                The claim cannot be completed before this is settled. If another
                decision replaced it, or it is the same letter recorded twice, a
                manager corrects the amount to 0.00.
              </p>
              <DecisionAmount
                claimId={claimId}
                decision={d}
                waiting={null}
                onDone={refresh}
              />
            </div>
          ))}
          {s.decision && (
            <DecisionPeriods
              key={`${s.decision.decisionId}:${JSON.stringify(s.decision.periods)}`}
              claimId={claimId}
              decision={s.decision}
              onDone={refresh}
            />
          )}
        </div>
      </ClosedCaseLock>

      <DecisionReports reports={s.reports ?? []} onDone={refresh} />

      {(s.openDocuments ?? []).length > 0 && (
        <ClosedCaseLock control="payoutInvoices">
          <OpenDocuments documents={s.openDocuments} onDone={refresh} />
        </ClosedCaseLock>
      )}

      {s.readinessGated && (s.releases ?? []).length > 0 && (
        <div className="space-y-3">
          {(s.releases ?? []).map((r) => (
            <PayoutReleaseDetail
              key={r.releaseId}
              claimId={claimId}
              releaseId={r.releaseId}
              title={`Payout ${r.releaseId.slice(0, 8)} · ${euro(r.clientAmountEur)} to the client`}
              today={s.today}
              templateLabels={TEMPLATE_LABELS}
              onChanged={refresh}
            />
          ))}
        </div>
      )}

      {/* Releases: invoice number and payout-details review */}
      {(s.releases ?? []).length > 0 && (
        <div className="space-y-3">
          <h3 className="text-xs font-medium uppercase tracking-wide text-gray-500">
            Releases
          </h3>
          {(s.releases ?? []).map((r) => (
            <div
              key={r.releaseId}
              id={releaseAnchor(r.releaseId)}
              className={`scroll-mt-24 rounded-md ${
                r.releaseId === openRelease ? 'ring-2 ring-blue-500' : ''
              }`}
            >
              <ClosedCaseLock control="payoutRelease">
                <ReleaseRow
                  claimId={claimId}
                  today={s.today}
                  r={r}
                  onHold={!!s.hold}
                  transfer={s.transfers.find(
                    (t) => t.releaseId === r.releaseId
                  )}
                  onDone={refresh}
                />
              </ClosedCaseLock>
            </div>
          ))}
        </div>
      )}

      {/* Transfers */}
      {s.transfers.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-medium uppercase tracking-wide text-gray-500">
              Authorised payouts
            </h3>
            {s.transfers.some((t) => t.route === 'B') && (
              <Button size="sm" onClick={() => void downloadTransferMateCsv()}>
                TransferMate sheet (CSV)
              </Button>
            )}
          </div>
          {s.transfers.map((t) =>
            s.readinessGated ? (
              <TransferProgress
                key={t.releaseId}
                claimId={claimId}
                today={s.today}
                t={t}
                release={s.releases.find((x) => x.releaseId === t.releaseId)}
                routeLabel={
                  t.route ? ROUTE_LABEL[t.route] : 'Method not chosen'
                }
                onDone={refresh}
              />
            ) : (
              <ClosedCaseLock key={t.releaseId} control="payoutTransfer">
                <TransferRow
                  claimId={claimId}
                  today={s.today}
                  t={t}
                  onDone={refresh}
                />
              </ClosedCaseLock>
            )
          )}
        </div>
      )}

      {s.readinessGated && s.transfers.length > 0 && (
        <ReviewInvitationPanel claimId={claimId} />
      )}

      {/* Tasks */}
      <div className="space-y-2">
        <h3 className="text-xs font-medium uppercase tracking-wide text-gray-500">
          Payout tasks
        </h3>
        {openTasks.length === 0 ? (
          <p className="text-gray-400">No open tasks.</p>
        ) : (
          <ul className="space-y-2">
            {openTasks.map((t) => (
              <li key={t.id} className="rounded-md border border-gray-200 p-3">
                <StatusDot tone={t.urgent ? 'bad' : 'wait'}>
                  {t.urgent ? 'Urgent: ' : ''}
                  {t.label}
                </StatusDot>
                {t.detail && (
                  <p className="mt-1 text-xs text-gray-600">{t.detail}</p>
                )}
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {t.closesItself ? (
                    <Link
                      href="/claims/missing-documents"
                      className="text-xs text-brand-dark underline"
                    >
                      Record a follow-up
                    </Link>
                  ) : (
                    <ManagerOnly
                      capability={t.managerCapability ?? 'cases.work'}
                      text="A manager completes this task."
                    >
                      <input
                        aria-label="Resolution note"
                        value={taskNote[t.id] ?? ''}
                        onChange={(e) =>
                          setTaskNote({ ...taskNote, [t.id]: e.target.value })
                        }
                        placeholder={taskNoteHint(t)}
                        className={`${inputClass} max-w-xs`}
                      />
                      <Button
                        size="sm"
                        disabled={
                          act.isPending || !mayComplete(t, taskNote[t.id] ?? '')
                        }
                        onClick={() =>
                          act.mutate(() =>
                            resolvePayoutTask(
                              t.id,
                              taskNote[t.id]?.trim() || null
                            )
                          )
                        }
                      >
                        Mark done
                      </Button>
                    </ManagerOnly>
                  )}
                  <span className="text-xs text-gray-400">
                    opened {formatDate(t.createdAt, true)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* E-mail log */}
      <div className="space-y-2">
        <h3 className="text-xs font-medium uppercase tracking-wide text-gray-500">
          Payout e-mails
        </h3>
        {s.emails.filter((e) => e.status !== 'settled').length === 0 ? (
          <p className="text-gray-400">None sent yet.</p>
        ) : (
          <ul className="space-y-1">
            {s.emails
              .filter((e) => e.status !== 'settled')
              .map((e) => (
                <li key={e.id} className="flex flex-wrap gap-x-3 text-xs">
                  <span className="font-medium text-gray-800">
                    {TEMPLATE_LABELS[e.template] ?? e.template}
                  </span>
                  <span className="text-gray-500">
                    {e.status === 'sent'
                      ? `sent ${formatDate(e.sentAt, true)}`
                      : 'sending…'}
                  </span>
                  {e.recipient && (
                    <span className="text-gray-400">to {e.recipient}</span>
                  )}
                </li>
              ))}
          </ul>
        )}
      </div>

      {act.isError && <ErrorText error={act.error} fallback="Could not save" />}
    </div>
  );
}

/** The two dates Vividius verifies; entered together. */
function DeadlineFields({
  id,
  today,
  notificationDate,
  objectionDeadline,
  onNotificationDate,
  onObjectionDeadline,
}: {
  id: string;
  today: string;
  notificationDate: string;
  objectionDeadline: string;
  onNotificationDate: (v: string) => void;
  onObjectionDeadline: (v: string) => void;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <Field
        label="Notification date"
        htmlFor={`${id}-notified`}
        hint="Verified by Vividius"
      >
        <input
          id={`${id}-notified`}
          type="date"
          max={today}
          value={notificationDate}
          onChange={(e) => onNotificationDate(e.target.value)}
          className={inputClass}
        />
      </Field>
      <Field
        label="Formal objection deadline"
        htmlFor={`${id}-deadline`}
        hint="Verified by Vividius, never calculated"
      >
        <input
          id={`${id}-deadline`}
          type="date"
          value={objectionDeadline}
          onChange={(e) => onObjectionDeadline(e.target.value)}
          className={inputClass}
        />
      </Field>
    </div>
  );
}

const oneDateMissing = (a: string, b: string) => !a !== !b;

/**
 * Formal objection deadline of the published decision. Until both dates
 * are entered the client is told to check the decision, and the admin and
 * Vividius have an open alert.
 */
function DecisionDeadline({
  claimId,
  today,
  decision,
  onDone,
}: {
  claimId: string;
  today: string;
  decision: EscrowDecision;
  onDone: () => void;
}) {
  const f = decision.formalDeadline!;
  const [notificationDate, setNotificationDate] = useState(
    f.status === 'unverified' ? '' : (decision.notificationDate ?? '')
  );
  const [deadline, setDeadline] = useState(f.date ?? '');
  const save = useMutation({
    mutationFn: () =>
      saveDecisionDeadline(claimId, decision.decisionId, {
        notificationDate: notificationDate || null,
        objectionDeadline: deadline || null,
      }),
    onSuccess: onDone,
  });
  const clears = f.status !== 'unverified' && !notificationDate && !deadline;
  const unchanged =
    deadline === (f.date ?? '') &&
    notificationDate ===
      (f.status === 'unverified' ? '' : (decision.notificationDate ?? ''));
  return (
    <div className="space-y-2 rounded-md border border-gray-200 p-3">
      <StatusDot tone={f.status === 'verified' ? 'good' : 'bad'}>
        {f.status === 'unverified'
          ? 'Objection deadline not verified'
          : f.status === 'passed'
            ? `Objection deadline ${formatDate(f.date)} appears to have passed`
            : `Objection deadline ${formatDate(f.date)}`}
      </StatusDot>
      <p className="text-xs text-gray-600">
        {decision.openToClient
          ? f.status === 'unverified'
            ? 'The client sees “Check the objection deadline in your decision now”.'
            : 'The client sees this date.'
          : decision.endedUndecided
            ? ENDED_CLIENT_TEXT
            : `The client sees nothing yet: the decision opens once it is matched to the funds${
                f.status === 'unverified'
                  ? ', then with “Check the objection deadline in your decision now”.'
                  : ', then with this date.'
              }`}{' '}
        {f.status === 'unverified' &&
          'Ask Vividius for both dates and enter them here. '}
        Review requested by {formatDate(decision.reviewBy)}
        {decision.reviewOutcome === 'confirmed'
          ? ' · client confirmed the decision'
          : decision.reviewOutcome === 'disputed'
            ? ' · client reported a problem'
            : ''}
        .
      </p>
      <DeadlineFields
        id="dec"
        today={today}
        notificationDate={notificationDate}
        objectionDeadline={deadline}
        onNotificationDate={setNotificationDate}
        onObjectionDeadline={setDeadline}
      />
      <Button
        disabled={
          save.isPending ||
          unchanged ||
          oneDateMissing(notificationDate, deadline)
        }
        onClick={() => save.mutate()}
      >
        {clears ? 'Mark as not verified' : 'Save verified dates'}
      </Button>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save the dates" />
      )}
    </div>
  );
}

function PublishUpload({
  claimId,
  today,
  upload,
  withDeadline,
  onDone,
}: {
  claimId: string;
  today: string;
  /** DRV decisions carry a formal objection deadline; bAV does not. */
  withDeadline: boolean;
  upload: WaitingDecision;
  onDone: () => void;
}) {
  const [receivedAt, setReceivedAt] = useState(upload.receivedAt ?? '');
  const [atlaesReceivedAt, setAtlaesReceivedAt] = useState(
    upload.atlaesReceivedAt
  );
  const [reviewBy, setReviewBy] = useState('');
  const [recipient, setRecipient] = useState<DecisionRecipient>(
    upload.recipient ?? 'client'
  );
  const [notificationDate, setNotificationDate] = useState(
    upload.notificationDate ?? ''
  );
  const [deadline, setDeadline] = useState(upload.objectionDeadline ?? '');
  const [conflictReason, setConflictReason] = useState('');
  const [decisionDate, setDecisionDate] = useState('');
  const mayOverride = useCan()('decision.override_type');
  const [confirmed, setConfirmed] = useState(false);
  const [override, setOverride] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [rejectReason, setRejectReason] = useState<string | null>(null);
  const publish = useMutation({
    mutationFn: () =>
      publishDecision(claimId, upload.decisionId, {
        receivedAt: receivedAt || null,
        decisionDate: decisionDate || null,
        atlaesReceivedAt: atlaesReceivedAt || null,
        reviewBy: reviewBy || null,
        recipient,
        notificationDate: notificationDate || null,
        objectionDeadline: deadline || null,
        confirmRefundDecision: confirmed,
        decisionTypeOverride: override ? overrideReason.trim() : null,
        conflictReason: conflictReason.trim() || null,
      }),
    onSuccess: onDone,
  });
  const reject = useMutation({
    mutationFn: () =>
      rejectDecisionUpload(claimId, upload.decisionId, rejectReason!.trim()),
    onSuccess: onDone,
  });
  const noDate = upload.findings.some((f) => f.code === NO_DATE);
  const findings = openFindings(upload.findings, decisionDate);
  const held = findingsMissing(findings, conflictReason, mayOverride);
  const mustConfirm = needsDecisionConfirmation(publish.error);
  const blocked = isNotADecision(publish.error);
  const overridden =
    override && overrideReason.trim().length >= OVERRIDE_REASON_MIN;
  return (
    <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 p-3">
      <p>
        {upload.byClient
          ? 'The client uploaded a copy of the decision'
          : 'A decision was recorded and is internal until it is checked'}
        {upload.uploadedAt ? ` on ${formatDate(upload.uploadedAt, true)}` : ''}.{' '}
        {upload.documentUrl && (
          <a
            href={upload.documentUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="underline"
          >
            Open the file
          </a>
        )}
      </p>
      <p className="text-xs text-gray-600">
        Check the letter, record who received it and when, and verify the review
        date.{' '}
        {withDeadline
          ? 'Enter the objection deadline once Vividius verified it; without it the case gets an urgent alert. The client sees the decision when the refund is matched.'
          : 'Publishing shows it to the client and starts the review.'}
      </p>
      <p>
        Decision of{' '}
        {upload.decisionDate ? formatDate(upload.decisionDate) : '–'}
        {' · '}
        {upload.office ?? 'office not recorded'}
        {' · '}
        {upload.refundAmountEur === null
          ? 'no amount'
          : `€${upload.refundAmountEur.toFixed(2)}`}
      </p>
      {findings.length > 0 && (
        <ul className="list-disc space-y-1 pl-5">
          {findings.map((f) => (
            <li key={f.code} className={f.blocking ? 'text-red-700' : ''}>
              {f.text}
            </li>
          ))}
        </ul>
      )}
      {noDate && (
        <Field
          label="Decision date (required)"
          htmlFor={`decision-date-${upload.decisionId}`}
          hint="As printed on the letter"
        >
          <input
            id={`decision-date-${upload.decisionId}`}
            type="date"
            max={today}
            value={decisionDate}
            onChange={(e) => setDecisionDate(e.target.value)}
            className={inputClass}
          />
        </Field>
      )}
      {(findings.some((f) => f.blocking && f.code !== NO_DATE) ||
        needsConflictReason(publish.error)) && (
        <Field
          label="Why is the file right for this case?"
          htmlFor={`conflict-${upload.decisionId}`}
          hint={held ?? 'For our records only.'}
        >
          <input
            id={`conflict-${upload.decisionId}`}
            value={conflictReason}
            maxLength={1000}
            onChange={(e) => setConflictReason(e.target.value)}
            className={inputClass}
          />
        </Field>
      )}
      <div className="grid gap-2 sm:grid-cols-4">
        <Field label="Received by" htmlFor="pub-recipient">
          <select
            id="pub-recipient"
            value={recipient}
            onChange={(e) => setRecipient(e.target.value as DecisionRecipient)}
            className={inputClass}
          >
            <option value="client">Client</option>
            <option value="law_firm">Law firm</option>
            <option value="atlaes">ATLAES</option>
          </select>
        </Field>
        <Field label="Received on" htmlFor="pub-received">
          <input
            id="pub-received"
            type="date"
            max={today}
            value={receivedAt}
            onChange={(e) => setReceivedAt(e.target.value)}
            className={inputClass}
          />
        </Field>
        <Field label="ATLAES received" htmlFor="pub-atlaes">
          <input
            id="pub-atlaes"
            type="date"
            max={today}
            value={atlaesReceivedAt}
            onChange={(e) => setAtlaesReceivedAt(e.target.value)}
            className={inputClass}
          />
        </Field>
        <Field
          label="Review due"
          htmlFor="pub-review"
          hint="Leave empty to calculate"
        >
          <input
            id="pub-review"
            type="date"
            value={reviewBy}
            onChange={(e) => setReviewBy(e.target.value)}
            className={inputClass}
          />
        </Field>
      </div>
      {withDeadline && (
        <DeadlineFields
          id="pub"
          today={today}
          notificationDate={notificationDate}
          objectionDeadline={deadline}
          onNotificationDate={setNotificationDate}
          onObjectionDeadline={setDeadline}
        />
      )}
      {upload.rejectionWording && !mustConfirm && (
        <p className="text-sm text-red-700">
          This letter also contains rejection wording. Check what is refused
          before you publish.
        </p>
      )}
      {(blocked || override) && (
        <DecisionOverride
          id={upload.decisionId}
          open={override}
          reason={overrideReason}
          onOpen={setOverride}
          onReason={setOverrideReason}
        />
      )}
      {mustConfirm && (
        <label className="flex items-start gap-2 text-sm text-gray-800">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
            className="mt-0.5"
          />
          <span>
            {upload.rejectionWording && (
              <strong className="block text-red-700">
                This letter also contains rejection wording. Check what is
                refused before you confirm.
              </strong>
            )}
            I opened the file and confirm that the pension office grants the
            refund.
          </span>
        </label>
      )}
      <Button
        variant="primary"
        disabled={
          publish.isPending ||
          !!held ||
          (mustConfirm && !confirmed) ||
          ((blocked || override) && !overridden) ||
          !receivedAt ||
          oneDateMissing(notificationDate, deadline)
        }
        onClick={() => publish.mutate()}
      >
        Verify and publish
      </Button>{' '}
      {rejectReason === null ? (
        <Button onClick={() => setRejectReason('')}>Reject this file</Button>
      ) : (
        <div className="space-y-2 border-t border-amber-200 pt-2">
          <Field
            label="Why is this not the refund decision? (required)"
            htmlFor="reject-upload"
            hint={
              upload.byClient
                ? 'For our records only. The client sees in the account that this was not the refund decision and can upload again. No e-mail goes out.'
                : 'For our records only. The client sees nothing. If it came from a DRV letter, that letter is open again.'
            }
          >
            <textarea
              id="reject-upload"
              rows={2}
              maxLength={1000}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              className={inputClass}
            />
          </Field>
          <Button
            disabled={reject.isPending || rejectReason.trim().length < 5}
            onClick={() => reject.mutate()}
          >
            Reject this file
          </Button>{' '}
          <Button onClick={() => setRejectReason(null)}>Cancel</Button>
          {reject.isError && (
            <ErrorText
              error={reject.error}
              fallback="Could not reject the upload"
            />
          )}
        </div>
      )}
      {publish.isError && (
        <ErrorText error={publish.error} fallback="Could not publish" />
      )}
    </div>
  );
}

/** Lexware documents staff have to settle, outside any live release. */
function OpenDocuments({
  documents,
  onDone,
}: {
  documents: OpenLexwareDocument[];
  onDone: () => void;
}) {
  const act = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSettled: onDone,
  });
  return (
    <div className="space-y-2 rounded-md bg-amber-50 p-3 text-amber-900">
      <p className="font-medium">Lexware documents to settle</p>
      {documents.map((d) => (
        <div key={d.id} className="space-y-1">
          <p className="text-xs">
            {d.kind === 'cancellation'
              ? 'The cancellation document of an invoice is not confirmed.'
              : `The release was cancelled, but its invoice${d.invoiceNumber ? ` ${d.invoiceNumber}` : ''} was not.`}
            {d.error ? ` ${d.error}` : ''}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={act.isPending}
              onClick={() => act.mutate(() => settleLexwareDocument(d))}
            >
              {d.unconfirmed
                ? 'Look it up in Lexware again'
                : d.kind === 'cancellation'
                  ? 'Complete the cancellation in Lexware'
                  : 'Cancel the invoice'}
            </Button>
            {d.unconfirmed && (
              <ManagerOnly
                capability="invoices.confirm_absent"
                text="If it is not in Lexware, only a manager can confirm that."
              >
                <Button
                  variant="danger"
                  disabled={act.isPending}
                  onClick={() => {
                    if (
                      window.confirm(
                        d.kind === 'cancellation'
                          ? 'Did you look in Lexware, and is there no cancellation document for this invoice? A new one is created now.'
                          : 'Did you look in Lexware, and is there no invoice for this client and amount? It is closed here without a cancellation document.'
                      )
                    )
                      act.mutate(() => settleLexwareDocument(d, true));
                  }}
                >
                  I checked: not in Lexware
                </Button>
              </ManagerOnly>
            )}
          </div>
        </div>
      ))}
      {act.isError && (
        <ErrorText error={act.error} fallback="Could not settle it" />
      )}
    </div>
  );
}

const REVIEW_REASON_LABEL: Record<string, string> = {
  bank_details_changed: 'Bank details changed',
  holder_not_client: 'Account holder is not the client',
  country_mismatch: 'Bank country differs from the residence',
};

/**
 * One release: funds, status, the Lexware invoice whose number the client's
 * payment instruction needs (Lexware assigns it; ops can only ask Lexware
 * to create the invoice) and the "payout details need review" gate. A signed release under review is
 * not queued for the law firm until it is marked reviewed.
 */
function ReleaseRow({
  claimId,
  today,
  r,
  onHold,
  transfer,
  onDone,
}: {
  claimId: string;
  today: string;
  r: EscrowRelease;
  /** Payout hold on the case. */
  onHold: boolean;
  transfer: EscrowTransfer | undefined;
  onDone: () => void;
}) {
  // A delay is told until the money is on its way, or while it is missing.
  const sent =
    r.method.route === 'B'
      ? !!transfer?.onwardTransferDate
      : !!r.transfer?.completedOn;
  const act = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSuccess: onDone,
  });
  const inv = r.invoice;
  const issued = inv?.status === 'issued' || inv?.status === 'paid';
  // A number with no Lexware invoice behind it was typed in by hand before
  // this was locked down.
  // CompanyPension replaces such a number without asking.
  const handTyped = !issued && !!r.typedInvoiceNumber;
  const handNote =
    !issued && !r.readiness.gated && !handTyped ? r.invoiceNumber : null;
  const status = releaseStatus(r, onHold);
  const waitsForMatch =
    r.status === 'open' && r.readiness.gated && !r.readiness.matchedAt;
  return (
    <div className="space-y-2 rounded-md border border-gray-200 p-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="font-medium tabular-nums">
          €{r.amountReceivedEur.toFixed(2)}
        </span>
        <span className="text-gray-500">
          received {formatDate(r.valueDate)}
          {r.additional ? ' · additional refund' : ''}
        </span>
        <StatusDot tone={status.tone}>{status.text}</StatusDot>
        <span className="text-gray-500">
          {issued
            ? `Invoice ${inv?.invoiceNumber ?? r.invoiceNumber}`
            : r.invoiceNeeded
              ? waitsForMatch
                ? 'Invoice follows the match with the decision'
                : 'No Lexware invoice yet'
              : 'No invoice: there is no fee to charge'}
        </span>
      </div>
      {r.statementOverride && (
        <p className="break-words text-xs text-amber-900">
          {overrideText(r.statementOverride.reason, r.statementOverride.by)}
        </p>
      )}
      {r.additional && (
        <p className="text-xs text-gray-500">
          {r.additional.priorFees
            ? `Already charged before: ${euro(r.additional.priorFees.percentageFee)} service fee${
                r.additional.priorFees.lawFirmFee > 0
                  ? `, including ${euro(r.additional.priorFees.lawFirmFee)} for the law firm`
                  : ''
              }${
                r.additional.priorFees.deregistration > 0
                  ? `, plus ${euro(r.additional.priorFees.deregistration)} deregistration`
                  : ''
              }. This payout: ${euro(r.clientAmountEur)} to the client.`
            : 'Recorded without the fees of the earlier payout, so it is held. Cancel this release and record the funds again.'}
        </p>
      )}
      {!issued && r.invoiceNeeded && !waitsForMatch && (
        <div className="space-y-2 rounded-md bg-amber-50 p-3 text-amber-900">
          {handTyped && (
            <p>
              The invoice number {r.typedInvoiceNumber} was entered by hand:
              check Lexware. Only if there is no invoice there, a manager can
              create one; it replaces this number.
            </p>
          )}
          {handNote && (
            <p>
              The number {handNote} was entered by hand. A Lexware invoice
              created here replaces it.
            </p>
          )}
          {inv?.error && (
            <p className="text-xs">
              {inv.error.startsWith('Lexware') ? '' : 'Lexware: '}
              {inv.error}
            </p>
          )}
          {r.status === 'open' ? (
            <>
              <p className="text-xs">
                {r.readiness.endedCauses?.length
                  ? ENDED_CLIENT_TEXT
                  : 'The client can sign the payment instruction once Lexware has created the invoice.'}{' '}
                Lexware assigns the number.
              </p>
              {!handTyped && (
                <Button
                  disabled={act.isPending}
                  onClick={() =>
                    act.mutate(() => createReleaseInvoice(r.releaseId))
                  }
                >
                  {act.isPending
                    ? 'Checking...'
                    : inv?.unconfirmed
                      ? 'Look it up in Lexware again'
                      : 'Create invoice in Lexware'}
                </Button>
              )}
              {(inv?.unconfirmed || handTyped) && (
                <ManagerOnly
                  capability="invoices.confirm_absent"
                  text="If it is not in Lexware, only a manager can create a new one."
                >
                  <Button
                    variant="danger"
                    disabled={act.isPending}
                    onClick={() => {
                      if (
                        window.confirm(
                          'Did you look in Lexware, and is there no invoice for this client and amount? A new one is created now.'
                        )
                      )
                        act.mutate(() =>
                          createReleaseInvoice(r.releaseId, true)
                        );
                    }}
                  >
                    Not in Lexware: create it
                  </Button>
                </ManagerOnly>
              )}
            </>
          ) : (
            <p className="text-xs">
              The client already signed. Create the invoice in Lexware directly
              and tell Karl, so the record can be corrected.
            </p>
          )}
        </div>
      )}
      {(r.status === 'open' || r.readiness.rematch) && r.readiness.gated && (
        <Readiness
          claimId={claimId}
          r={r}
          busy={act.isPending}
          onMatch={(note, evidence, decisionId) =>
            act.mutate(() =>
              matchRelease(r.releaseId, note, evidence, decisionId)
            )
          }
          onInvite={(reason) =>
            act.mutate(() => inviteAnyway(r.releaseId, reason))
          }
        />
      )}
      <PayoutWithdrawalHold
        r={r}
        busy={act.isPending}
        onContinue={(reason) =>
          act.mutate(() => inviteAnyway(r.releaseId, reason))
        }
      />
      <StaffDecisions r={r} />
      <PayoutMethodLine
        r={r}
        busy={act.isPending}
        onClear={() => act.mutate(() => clearReleaseDestination(r.releaseId))}
      />
      <TransferLine
        r={r}
        busy={act.isPending}
        onPriority={(reason) =>
          act.mutate(() => setReleasePriority(r.releaseId, reason))
        }
        onPlan={() => act.mutate(() => setTransferPlan(r.releaseId))}
      />
      {r.readiness.gated &&
        (!sent || transfer?.receiptStatus === 'not_received') && (
          <DelayNote claimId={claimId} today={today} r={r} onDone={onDone} />
        )}
      {r.reviewPending && (
        <div className="space-y-2 rounded-md bg-amber-50 p-3 text-amber-900">
          <p className="font-medium">
            Payout details need review
            {r.status === 'signed'
              ? ': the payout is not queued for the law firm until reviewed.'
              : '.'}
          </p>
          <ul className="list-disc pl-5 text-xs">
            {r.reviewReasons.map((x, i) => (
              <li key={i}>
                {REVIEW_REASON_LABEL[x.kind] ?? x.kind}
                {x.detail ? `: ${x.detail}` : ''}
              </li>
            ))}
          </ul>
          {r.status === 'open' && r.readiness.decisionHold && (
            <p className="text-xs font-medium">{r.readiness.decisionHold}</p>
          )}
          <Button
            variant="primary"
            disabled={
              act.isPending ||
              (r.status === 'open' && !!r.readiness.decisionHold)
            }
            onClick={() => {
              if (
                window.confirm(
                  'Confirm the payout details were checked with the client and are correct.'
                )
              )
                act.mutate(() =>
                  clearReleaseReview(r.releaseId, r.accountConfirmedAt)
                );
            }}
          >
            Mark details reviewed
          </Button>
        </div>
      )}
      {!r.reviewPending && r.reviewClearedAt && (
        <p className="text-xs text-gray-500">
          Details reviewed {formatDate(r.reviewClearedAt, true)}.
        </p>
      )}
      {r.status === 'open' && (
        <ManagerOnly
          capability="money.reassign"
          text="Only a manager can cancel this release."
        >
          <Button
            disabled={act.isPending}
            onClick={() => {
              const reason = window.prompt(
                'Cancel this release? Its invoice is cancelled and a statement line goes back to the reconciliation queue, so the funds can be recorded again. Reason:'
              );
              if (reason && reason.trim())
                act.mutate(() => cancelRelease(r.releaseId, reason.trim()));
            }}
          >
            Cancel release
          </Button>
        </ManagerOnly>
      )}
      {act.isError && (
        <ErrorText error={act.error} fallback="Could not save the change" />
      )}
    </div>
  );
}

const euro = (n: number) =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'EUR' }).format(
    n
  );

/** What staff decided by hand on this release: who and why. */
function StaffDecisions({ r }: { r: EscrowRelease }) {
  const { approval, matchedAt, inviteDecisions = [] } = r.readiness;
  if (!approval && !inviteDecisions.length) return null;
  return (
    <div className="space-y-1 text-xs text-gray-700">
      {approval && (
        <p className="break-words">
          Match approved {formatDate(matchedAt, true)} by{' '}
          {approval.by ?? 'staff'}: “{approval.reason}”
        </p>
      )}
      {inviteDecisions.map((d, i) => (
        <p key={i} className="break-words">
          Payout goes on{' '}
          {d.causes.includes('rejected')
            ? 'although the claim is rejected'
            : 'although the client withdrew'}
          , {formatDate(d.at, true)} by {d.by ?? 'staff'}: “{d.reason}”
        </p>
      ))}
    </div>
  );
}

/** The law firm's transfer to the client, and the priority request. */
function TransferLine({
  r,
  busy,
  onPriority,
  onPlan,
}: {
  r: EscrowRelease;
  busy: boolean;
  onPriority: (reason: string | null) => void;
  onPlan: () => void;
}) {
  const t = r.transfer;
  return (
    <div className="space-y-2">
      {t && (t.parts.length > 1 || t.sent > 0) && (
        <p className="text-xs text-gray-500">
          {t.completedOn
            ? `Law firm sent ${euro(t.total)}`
            : t.sent > 0
              ? `Partially transferred: ${euro(t.sent)} of ${euro(t.total)}`
              : `Goes out in ${t.parts.length} transfers`}
          {': '}
          {t.parts
            .map(
              (p) =>
                `${euro(p.amount)} ${p.paidOn ? `on ${formatDate(p.paidOn)}` : 'open'}`
            )
            .join(', ')}
          .
        </p>
      )}
      {t?.needsPlan && (
        <div className="space-y-2 rounded-md bg-amber-50 p-3 text-amber-900">
          <p className="text-xs">
            {euro(t.total)} needs more than two days at the law firm’s daily
            limit. It cannot be sent until you approve separate transfers.
          </p>
          <Button
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  `Split ${euro(t.total)} into transfers on consecutive working days, starting today or the next working day?`
                )
              )
                onPlan();
            }}
          >
            Approve separate transfers
          </Button>
        </div>
      )}
      {r.priority ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-amber-50 p-3 text-xs text-amber-900">
          <span>
            Priority payout requested {formatDate(r.priority.at, true)}
            {r.priority.reason ? `: ${r.priority.reason}` : ''}. The law firm
            sees the request, not the reason.
          </span>
          <Button size="sm" disabled={busy} onClick={() => onPriority(null)}>
            Clear request
          </Button>
        </div>
      ) : (
        !t?.completedOn && (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              const reason = window.prompt(
                'Why should this payout go first? The law firm sees that priority is requested, not the reason. The queue order does not change.'
              );
              if (reason?.trim()) onPriority(reason.trim());
            }}
          >
            Request priority payout
          </Button>
        )
      )}
    </div>
  );
}

/** Bank country, currency and method the client asked for. */
function PayoutMethodLine({
  r,
  busy,
  onClear,
}: {
  r: EscrowRelease;
  busy: boolean;
  onClear: () => void;
}) {
  const { destination: d, route, estimate: e, ...m } = r.method;
  if (!d) return null;
  return (
    <div className="space-y-2">
      <p className="text-xs text-gray-500">
        Payout: {d.currency} to a bank in {d.country}
        {route ? ` · ${ROUTE_LABEL[route]}` : ' · no method confirmed yet'}
        {e
          ? ` · cost ${(e.tier * 100).toFixed(1)}% (€${e.costEur.toFixed(2)}) in the rate, ${
              e.estimate !== null && e.rateDate
                ? `estimate ${e.currency} ${e.estimate.toFixed(2)} at ${e.clientRate} (${formatDate(e.rateDate)})`
                : 'no estimate shown'
            }`
          : ''}
      </p>
      {m.restricted && r.status === 'open' && (
        <p className="rounded-md bg-amber-50 p-3 text-xs text-amber-900">
          Payouts to this country or claim are on hold. The client sees “We need
          to check your payout options” and cannot continue.
        </p>
      )}
      {m.needsClearance && (
        <div className="space-y-2 rounded-md bg-amber-50 p-3 text-amber-900">
          <p className="font-medium">Check the conversion for this account</p>
          <p className="text-xs">
            Ask SummitFX whether {d.currency} can be paid to a bank in{' '}
            {d.country} and which bank details it needs. The client can already
            use the other methods. Allowing it sends the client one e-mail that
            they can continue.
          </p>
          {r.readiness.decisionHold && (
            <p className="text-xs font-medium">{r.readiness.decisionHold}</p>
          )}
          <Button
            disabled={busy || !!r.readiness.decisionHold}
            onClick={() => {
              if (
                window.confirm(
                  `Allow conversion to ${d.currency} for this payout? The client gets an e-mail.`
                )
              )
                onClear();
            }}
          >
            Allow managed conversion
          </Button>
        </div>
      )}
    </div>
  );
}

const MATCHED_BY: Record<string, string> = {
  auto: 'amounts agree to the cent',
  backfill: 'case already in progress',
  staff: 'matched by staff',
};

/**
 * Payout spec v1.5: a GPR release stays closed to the client (no e-mail,
 * task or screen) until the published decision is matched to these funds.
 */
function Readiness({
  claimId,
  r,
  busy,
  onMatch,
  onInvite,
}: {
  claimId: string;
  r: EscrowRelease;
  busy: boolean;
  onMatch: (
    note: string | null,
    evidenceDocumentId: string | null,
    decisionId: string | null
  ) => void;
  onInvite: (reason: string) => void;
}) {
  const x = r.readiness;
  const [note, setNote] = useState('');
  const [evidence, setEvidence] = useState('');
  const choices = x.decisionChoices ?? [];
  const [picked, setPicked] = useState('');
  const belongsTo =
    (
      choices.find((d) => d.decisionId === picked) ??
      choices.find((d) => d.suggested)
    )?.decisionId ?? null;
  const needsReason = !x.matchedAt && !!(x.gap || x.heldReason);
  const claim = useQuery({
    queryKey: ['admin-claim', claimId],
    queryFn: () => getClaimDetail(claimId),
    enabled: needsReason,
  });
  const documents = (claim.data?.documents ?? []).filter((d) => d.document);
  if (x.matchedAt && x.endedCauses?.length)
    return (
      <div className="space-y-2 rounded-md bg-amber-50 p-3 text-amber-900">
        <p className="font-medium">
          {x.endedCauses.includes('rejected')
            ? x.endedCauses.includes('withdrawn')
              ? 'The claim is rejected and the client withdrew'
              : 'The claim is rejected'
            : 'The client withdrew from the contract'}
        </p>
        <p className="text-xs">
          The payout is matched, but the client gets no invitation and no
          reminders. A manager can invite the client anyway.
        </p>
        {x.decisionHold && (
          <p className="text-xs font-medium">{x.decisionHold}</p>
        )}
        <ManagerOnly capability="money.approve_difference">
          <Field
            label="Why should the client be invited?"
            htmlFor={`invite-note-${r.releaseId}`}
          >
            <textarea
              id={`invite-note-${r.releaseId}`}
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className={inputClass}
            />
          </Field>
          <Button
            variant="primary"
            disabled={busy || !note.trim() || !!x.decisionHold}
            onClick={() => onInvite(note.trim())}
          >
            Invite anyway
          </Button>
        </ManagerOnly>
      </div>
    );
  if (x.matchedAt)
    return (
      <p className="text-xs text-gray-500">
        Decision matched {formatDate(x.matchedAt, true)}
        {x.matchedBy
          ? ` (${MATCHED_BY[x.matchedBy] ?? x.matchedBy})`
          : ''}.{' '}
        {x.uncheckedSinceMatch
          ? 'A newer decision arrived since and waits for its check. The invitation goes out once it is verified and published with the same amount; after a rejection, with the next daily check.'
          : waitsForInvoice(r)
            ? 'The client can open the payout; the invitation goes out once the invoice is there.'
            : 'The client can open the payout; the invitation goes out once.'}
      </p>
    );
  const decision =
    x.decisionAmountEur !== null ? `€${x.decisionAmountEur.toFixed(2)}` : null;
  const corrected = !!x.rematch?.startsWith('The amount of');
  // Signed for the older decision: no gap of its own, only the hold.
  const signed = r.status === 'signed';
  const text = x.rematch
    ? `${x.rematch} Compare ${corrected ? 'the decision' : 'both decisions'} with the payment. The payout goes on only when a manager matches it again.${
        x.gap === 'award_unclear'
          ? ' First record on the decision above whether it states the additional amount or the revised total.'
          : ''
      }`
    : x.gap === 'decision_paid'
      ? 'The published decision was already paid out. Upload and publish the further decision for this credit. If the credit belongs to the earlier decision after all, match by hand with a reason.'
      : x.gap === 'award_unclear'
        ? 'Record on the decision above whether it states the additional amount or the revised total.'
        : x.gap === 'decision_missing'
          ? 'No published decision yet. The client hears nothing about the payout until the decision is published and matched to these funds.'
          : x.gap === 'amount_missing'
            ? 'The decision has no refund amount on file. Enter it on the decision above (an exact match opens the payout by itself), or match by hand.'
            : x.gap === 'amount_mismatch'
              ? `The decision ${r.additional ? 'newly awards' : 'says'} ${decision}, €${r.amountReceivedEur.toFixed(2)} arrived. Check with the law firm, then match by hand with a reason or cancel the release.`
              : 'Waiting for staff to match the decision to these funds.';
  const canMatch = x.gap !== 'decision_missing' && x.gap !== 'award_unclear';
  const match = (
    <Button
      variant="primary"
      disabled={busy || (needsReason && !note.trim())}
      onClick={() => {
        if (needsReason)
          onMatch(
            note.trim(),
            evidence || null,
            choices.length > 1 ? belongsTo : null
          );
        else if (
          window.confirm(
            'Match the latest published decision to these funds? The client is invited once.'
          )
        )
          onMatch(null, null, null);
      }}
    >
      {x.rematch ? 'Match again' : 'Match decision to these funds'}
    </Button>
  );
  return (
    <div className="space-y-2 rounded-md bg-amber-50 p-3 text-amber-900">
      <p className="font-medium">
        {x.rematch
          ? corrected
            ? 'Decision corrected: match the payment again'
            : 'Newer decision: match the payment again'
          : 'Not open to the client yet'}
      </p>
      <p className="text-xs">{text}</p>
      {x.managerNote && !x.rematch && (
        <p className="text-xs">{x.managerNote}</p>
      )}
      {canMatch && !needsReason && match}
      {canMatch && needsReason && (
        <ManagerOnly
          capability="money.approve_difference"
          text="Only a manager can approve this match."
        >
          {choices.length > 1 && (
            <Field
              label="Which decision does this payment belong to?"
              htmlFor={`match-decision-${r.releaseId}`}
            >
              <select
                id={`match-decision-${r.releaseId}`}
                value={belongsTo ?? ''}
                onChange={(e) => setPicked(e.target.value)}
                className={inputClass}
              >
                {choices.map((d, i) => (
                  <option key={d.decisionId} value={d.decisionId}>
                    {d.decisionDate
                      ? `Decision of ${formatDate(d.decisionDate)}`
                      : 'Decision without a date'}
                    {d.amountEur === null
                      ? ', no amount'
                      : `, €${d.amountEur.toFixed(2)}`}
                    {i === 0 ? ' (latest)' : ''}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field
            label={
              x.rematch
                ? signed
                  ? 'Why may the signed payout go on with its amount?'
                  : 'Why may the payout go on with this amount?'
                : x.gap === 'decision_paid'
                  ? 'Why does this credit belong to the decision that was already paid out?'
                  : x.gap
                    ? 'The amounts do not match to the cent. Why do this decision and these funds belong together?'
                    : `${x.heldReason} Why do you approve this match?`
            }
            htmlFor={`match-note-${r.releaseId}`}
          >
            <textarea
              id={`match-note-${r.releaseId}`}
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className={inputClass}
            />
          </Field>
          {documents.length > 0 && (
            <Field
              label="Document that supports it (optional)"
              htmlFor={`match-evidence-${r.releaseId}`}
            >
              <select
                id={`match-evidence-${r.releaseId}`}
                value={evidence}
                onChange={(e) => setEvidence(e.target.value)}
                className={inputClass}
              >
                <option value="">None</option>
                {documents.map((d) => (
                  <option key={d.id} value={d.documentId}>
                    {d.document?.fileName} ({formatDate(d.createdAt)})
                  </option>
                ))}
              </select>
            </Field>
          )}
          {match}
        </ManagerOnly>
      )}
    </div>
  );
}

function TransferRow({
  claimId,
  today,
  t,
  onDone,
}: {
  claimId: string;
  today: string;
  t: EscrowTransfer;
  onDone: () => void;
}) {
  const [amount, setAmount] = useState(
    t.onwardAmount !== null ? String(t.onwardAmount) : ''
  );
  const [currency, setCurrency] = useState(t.onwardCurrency ?? '');
  const [transferDate, setTransferDate] = useState(t.onwardTransferDate ?? '');
  const [arrival, setArrival] = useState(t.expectedArrivalDate ?? '');
  const [receipt, setReceipt] = useState<File | null>(null);
  const save = useMutation({
    mutationFn: () =>
      t.route === 'B'
        ? recordOnwardTransfer(claimId, t.releaseId, {
            amount,
            currency,
            transferDate,
            expectedArrival: arrival,
            receipt,
          })
        : setExpectedArrival(claimId, t.releaseId, arrival || null),
    onSuccess: () => {
      setReceipt(null);
      onDone();
    },
  });
  const receiptTone =
    t.receiptStatus === 'confirmed'
      ? 'good'
      : t.receiptStatus === 'not_received'
        ? 'bad'
        : 'neutral';
  return (
    <div className="space-y-2 rounded-md border border-gray-200 p-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-medium">
          {t.route ? ROUTE_LABEL[t.route] : 'Method not chosen'}
        </span>
        <span className="text-xs text-gray-500">
          signed {formatDate(t.signedAt, true)}
        </span>
        <StatusDot tone={receiptTone}>
          {t.receiptStatus === 'confirmed'
            ? 'Client confirmed receipt'
            : t.receiptStatus === 'not_received'
              ? 'Client reports not received'
              : 'Receipt not confirmed yet'}
        </StatusDot>
      </div>
      {t.withdrawalOpen ? (
        <WithdrawalStop />
      ) : t.route === 'B' ? (
        <>
          <p className="text-xs text-gray-600">
            Record the TransferMate payment to the client. E4B goes once the
            amount, currency, date, expected arrival and receipt are all in.
          </p>
          <div className="grid gap-2 sm:grid-cols-5">
            <Field label="Amount sent" htmlFor={`amt-${t.releaseId}`}>
              <input
                id={`amt-${t.releaseId}`}
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className={inputClass}
              />
            </Field>
            <Field label="Currency" htmlFor={`cur-${t.releaseId}`}>
              <input
                id={`cur-${t.releaseId}`}
                maxLength={3}
                value={currency}
                onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                className={inputClass}
              />
            </Field>
            <Field label="Transfer date" htmlFor={`td-${t.releaseId}`}>
              <input
                id={`td-${t.releaseId}`}
                type="date"
                max={today}
                value={transferDate}
                onChange={(e) => setTransferDate(e.target.value)}
                className={inputClass}
              />
            </Field>
            <Field label="Expected arrival" htmlFor={`ea-${t.releaseId}`}>
              <input
                id={`ea-${t.releaseId}`}
                type="date"
                value={arrival}
                onChange={(e) => setArrival(e.target.value)}
                className={inputClass}
              />
            </Field>
            <Field
              label="Receipt"
              htmlFor={`rc-${t.releaseId}`}
              hint={
                t.hasReceipt ? 'On file; upload to replace' : 'PDF or image'
              }
            >
              <input
                id={`rc-${t.releaseId}`}
                type="file"
                accept="application/pdf,image/*"
                onChange={(e) => setReceipt(e.target.files?.[0] ?? null)}
                className="block w-full text-xs"
              />
            </Field>
          </div>
        </>
      ) : (
        <div className="flex flex-wrap items-end gap-2">
          <Field
            label="Expected arrival"
            htmlFor={`ea-${t.releaseId}`}
            hint="Schedules the arrival check (E5)"
          >
            <input
              id={`ea-${t.releaseId}`}
              type="date"
              value={arrival}
              onChange={(e) => setArrival(e.target.value)}
              className={inputClass}
            />
          </Field>
        </div>
      )}
      <Button
        size="sm"
        disabled={save.isPending || t.withdrawalOpen}
        onClick={() => save.mutate()}
      >
        Save
      </Button>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </div>
  );
}
