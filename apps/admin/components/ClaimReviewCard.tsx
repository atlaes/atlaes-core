'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, RotateCcw, Upload } from 'lucide-react';
import {
  answerReviewCheck,
  approveReview,
  closeCorrection,
  getReview,
  previewPackUrl,
  replaceClaimDocument,
  releaseToFirmByPerson,
  requestCorrection,
  resetFirmPack,
  saveA1002Date,
  setFileFrom,
  type ReviewState,
} from '@/lib/review-api';
import {
  Button,
  ErrorText,
  Field,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';
import { HELD_FOR_NEW_PACK, packKeptText } from '@/lib/correction-hold-rules';
import { FILE_FROM_MAIL } from '@/lib/identity-window-rules';
import { approvalStop } from '@/lib/order-rules';
import {
  checksOpen,
  correctionStop,
  releaseButton,
  releaseResultText,
  takenBackText,
} from '@/lib/review-check-rules';
import { useCan } from '@/contexts/AuthContext';
import { ReviewChecks } from '@/components/ReviewChecks';
import type { ViewerDoc } from '@/components/DocumentViewer';

interface CorrectionItem {
  message: string;
  documentRole: string;
  part: string;
}
const emptyItem = (): CorrectionItem => ({
  message: '',
  documentRole: '',
  part: '',
});

const BLOCK_HINT: Record<string, string> = {
  ended:
    'The claim is rejected, completed or withdrawn. It is not released to the firm.',
  survivor_pack:
    'Checked. The paperwork for a surviving-spouse claim is prepared by hand; the claim is not released to the firm.',
  hold: 'Resolve the hold first; the case goes to the firm once it is cleared.',
  papers_missing:
    'Waiting for the certified A1002. The check starts with the upload.',
  unchecked_upload:
    'An upload needs a look first: see “Order and uploads” on this page.',
  identity_change_unchecked:
    'The client reported a change. Check it before the case goes on.',
  file_from: 'Checked. It goes to the firm on its earliest filing date.',
};
/** A GPR case is released by a person. */
const GPR_HINT: Record<string, string> = {
  posting_recorded:
    'A posting date is recorded for this application. It counts as posted and is not released to the law firm. If the date is wrong, tell a manager.',
  manual_application:
    'Not released: a Turkish citizen who lives outside Germany applies on another form than the V0901. See “Application by hand” on this page.',
  hold: 'Resolve the hold first; then the case can be released.',
  file_from:
    'Checked. It can be released from its earliest filing date; you get a task on that day.',
};

/**
 * Claim page: the ATLAES check before the law firm (15 Dec 2026). Ops
 * compare the passport, signatures and uploads with what the client
 * entered, preview the pack the firm will get, then approve the claim (a
 * GPR case then waits for “Release to the law firm”; others go to the firm
 * now, or on their earliest filing date) or ask the client
 * for a correction (e-mail + a task in their account; their upload can
 * replace one document). Ops can also replace a document themselves and
 * discard a pack the firm has not sent yet. Renders nothing for claims
 * that are not on the law-firm route.
 */
export function ClaimReviewCard({
  claimId,
  claimName,
  wrap,
  onPreview,
  onChanged,
}: {
  claimId: string;
  claimName: string;
  wrap: (body: React.ReactNode) => React.ReactNode;
  onPreview: (doc: ViewerDoc) => void;
  onChanged?: () => void;
}) {
  const queryClient = useQueryClient();
  const can = useCan();
  const key = ['admin-claim-review', claimId];
  const state = useQuery({ queryKey: key, queryFn: () => getReview(claimId) });

  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const [correction, setCorrection] = useState<{
    items: CorrectionItem[];
    dueDate: string;
  } | null>(null);
  const [replaceRole, setReplaceRole] = useState('');
  const [fileFromInput, setFileFromInput] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  /** Of the last preview; null: not opened yet. */
  const [warnings, setWarnings] = useState<string[] | null>(null);

  useEffect(() => {
    if (!state.data) return;
    setTicked(state.data.checked);
    setFileFromInput(state.data.fileFrom ?? '');
  }, [state.data]);

  const done = (data: ReviewState, message?: string) => {
    queryClient.setQueryData(key, data);
    setNotice(message ?? null);
    queryClient.invalidateQueries({ queryKey: ['client-requests', claimId] });
    onChanged?.();
  };
  const approve = useMutation({
    mutationFn: () => approveReview(claimId, ticked),
    onSuccess: (data) =>
      done(
        data,
        data.release.released && !data.release.stoppedAt
          ? 'Approved and released to the law firm.'
          : data.release.block === 'file_from' && !data.releasedByPerson
            ? `Approved. It goes to the firm on ${formatDate(data.fileFrom)}.`
            : data.release.block === 'survivor_pack'
              ? 'Approved. Not released: the paperwork is prepared by hand.'
              : data.releasedByPerson
                ? 'Approved. Not released yet: that is a separate step.'
                : 'Approved.'
      ),
  });
  const answer = useMutation({
    mutationFn: (input: Parameters<typeof answerReviewCheck>[1]) =>
      answerReviewCheck(claimId, input),
    onSuccess: (data) => done(data),
  });
  const certified = useMutation({
    mutationFn: (input: Parameters<typeof saveA1002Date>[1]) =>
      saveA1002Date(claimId, input),
    onSuccess: (data) => done(data, 'Certification date saved.'),
  });
  const release = useMutation({
    mutationFn: async (askClient: boolean) => {
      const result = await releaseToFirmByPerson(claimId, askClient);
      return { result, review: await getReview(claimId) };
    },
    onSuccess: (r) =>
      done(
        r.review,
        releaseResultText(r.result, (d) => formatDate(d, true))
      ),
  });
  const ask = useMutation({
    mutationFn: (input: NonNullable<typeof correction>) =>
      requestCorrection(claimId, {
        items: input.items.map((i) => ({
          message: i.message.trim(),
          documentRole: i.documentRole || null,
          part: (i.documentRole && i.part.trim()) || null,
        })),
        dueDate: input.dueDate || null,
      }),
    onSuccess: (r) => {
      setCorrection(null);
      done(
        r.review,
        [
          r.emailedBefore
            ? 'The client was asked for exactly this already. No second e-mail was sent.'
            : r.channel === 'email'
              ? r.emailed
                ? 'The client was e-mailed and asked to reply with the document. Add it here with “Replace a document”, then approve.'
                : 'The e-mail was not sent: contact the client another way.'
              : r.emailed
                ? 'The client was e-mailed and has a task in their account.'
                : 'The task is in the client’s account, but the e-mail was not sent: contact them another way.',
          r.withdrawn ? takenBackText(r.review) : null,
        ]
          .filter(Boolean)
          .join(' ')
      );
    },
  });
  const close = useMutation({
    mutationFn: () => closeCorrection(claimId),
    onSuccess: (data) =>
      done(data, 'Correction closed; the claim is back to check.'),
  });
  const fileFrom = useMutation({
    mutationFn: (value: string | null) => setFileFrom(claimId, value),
    onSuccess: (data) => done(data, 'Filing date saved.'),
  });
  const replace = useMutation({
    mutationFn: (input: { file: File; role: string }) =>
      replaceClaimDocument(claimId, input.file, input.role),
    onSuccess: (r) => {
      setReplaceRole('');
      done(
        r.review,
        r.held
          ? `Document replaced. ${HELD_FOR_NEW_PACK}`
          : r.packReset
            ? 'Document replaced. The firm’s pack was discarded and will be rebuilt on its next download.'
            : r.kept
              ? `Document replaced. ${packKeptText(r.kept, !!r.review.checks)}`
              : 'Document replaced.'
      );
    },
  });
  const reset = useMutation({
    mutationFn: () => resetFirmPack(claimId, 'reset by ATLAES'),
    onSuccess: (r) =>
      done(
        r.review,
        r.held
          ? HELD_FOR_NEW_PACK
          : 'Pack discarded; the firm gets a fresh one on its next download.'
      ),
  });

  if (state.isLoading) return null;
  if (state.isError || !state.data)
    return wrap(
      <ErrorText error={state.error} fallback="Could not load the check" />
    );
  const s = state.data;
  if (!s.applicable) return null;

  const busy =
    approve.isPending ||
    answer.isPending ||
    certified.isPending ||
    release.isPending ||
    ask.isPending ||
    close.isPending ||
    fileFrom.isPending ||
    replace.isPending ||
    reset.isPending;
  const error =
    approve.error ??
    answer.error ??
    certified.error ??
    release.error ??
    ask.error ??
    close.error ??
    fileFrom.error ??
    replace.error ??
    reset.error;
  const sent = !!s.release.firmSubmittedAt;
  const tone =
    s.status === 'approved'
      ? 'good'
      : s.status === 'changes_requested'
        ? 'wait'
        : 'info';
  const stop =
    approvalStop(s) ??
    correctionStop(s) ??
    (s.release.block === 'identity_change_unchecked'
      ? BLOCK_HINT.identity_change_unchecked
      : null);
  const notChecked = s.checks
    ? checksOpen(s.checks)
    : s.checklist.every((i) => ticked[i.key])
      ? null
      : 'Tick every check first';
  const firm = releaseButton(s);
  const dateLocked = s.fileFromDecided && !can('claims.decide');
  const pickReplacement = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file && replaceRole) replace.mutate({ file, role: replaceRole });
  };

  return wrap(
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <StatusDot tone={tone}>{s.statusLabel ?? 'Not checked'}</StatusDot>
        {s.statusAt && (
          <span className="text-xs text-gray-500">
            since {formatDate(s.statusAt, true)}
            {s.status === 'approved' && s.approvedBy
              ? ` · by ${s.approvedBy}`
              : ''}
          </span>
        )}
        <span className="text-xs text-gray-500">
          {s.release.released
            ? `With the firm since ${formatDate(s.release.releasedAt, true)}${s.release.downloadedAt ? `, pack downloaded ${formatDate(s.release.downloadedAt, true)}` : ''}${sent ? `, sent ${formatDate(s.release.firmSubmittedAt)}` : ''}${s.release.stoppedAt ? `. Stopped ${formatDate(s.release.stoppedAt, true)}: the portal shows “Versand gesperrt”. It goes back only with “Resume submission”, after the firm’s answer is recorded.` : ''}`
            : s.release.block && s.releasedByPerson && GPR_HINT[s.release.block]
              ? GPR_HINT[s.release.block]
              : s.releasedByPerson && s.status === 'approved'
                ? 'Approved, not released to the law firm yet.'
                : s.release.block && BLOCK_HINT[s.release.block]
                  ? BLOCK_HINT[s.release.block]
                  : 'Not visible to the law firm until approved.'}
        </span>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={s.packByHand}
          title={
            s.packByHand
              ? 'No automatic pack for surviving-spouse claims yet'
              : undefined
          }
          onClick={() =>
            onPreview({
              title: 'Pack preview (not for submission)',
              subtitle: claimName,
              fileType: 'application/pdf',
              load: async () => {
                const preview = await previewPackUrl(claimId);
                setWarnings(preview.warnings);
                return preview;
              },
            })
          }
        >
          <Eye className="h-3.5 w-3.5" />
          Preview the firm’s pack
        </Button>
        {s.canResetPack && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => reset.mutate()}
            title="Discard the pack the firm built; it is rebuilt on the next download. If the firm has downloaded a GPR pack already, the case is put on hold first."
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Discard firm pack
          </Button>
        )}
      </div>

      {!!warnings?.length && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-amber-900">
          <p className="font-medium">
            The pack in the preview needs a look at:
          </p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {!!s.corrections.length && (
        <div className="space-y-3 rounded-md border border-amber-200 bg-amber-50 p-3">
          {s.corrections.map((c) => (
            <div key={c.taskId}>
              <p className="font-medium text-amber-900">
                Asked of the client
                {c.documentLabel
                  ? ` (${c.documentLabel}${c.part ? `, only ${c.part}` : ''})`
                  : ''}
                {c.dueDate ? `, due ${formatDate(c.dueDate)}` : ''}
              </p>
              <p className="mt-1 whitespace-pre-line text-amber-900">
                {c.text}
              </p>
              <p className="mt-1 text-xs text-amber-800">
                {c.receivedAt
                  ? `Answer received ${formatDate(c.receivedAt, true)}: check it, then approve or ask again.`
                  : c.channel === 'email'
                    ? 'Waiting for the client’s e-mail reply. Add the document with “Replace a document”, then approve.'
                    : 'Waiting for the client.'}
              </p>
            </div>
          ))}
          {s.severalCorrections && (
            <p className="text-xs text-amber-800">
              Accept, close or ask again for each one under “Requests to the
              client”.{' '}
              {s.releasedByPerson
                ? 'Approving the application accepts the answers that came back; a request still with the client must be closed first.'
                : 'Approving the application settles all of them.'}
            </p>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => close.mutate()}
            title="Sorted another way (e-mail, phone): close the client task"
          >
            {s.corrections.length > 1
              ? 'Close all of these requests'
              : 'Close the request'}
          </Button>
        </div>
      )}

      {s.checks && (
        <ReviewChecks
          state={s}
          busy={busy}
          onAnswer={(check, value, note) =>
            answer.mutate({
              item: check.key,
              answer: value,
              note,
              seen: check.version,
            })
          }
          onCertifiedOn={(certifiedOn) =>
            certified.mutate({ certifiedOn, seen: s.a1002?.version ?? '' })
          }
        />
      )}
      {!s.checks && s.status !== 'approved' && (
        <fieldset className="space-y-1.5">
          <legend className="mb-1 text-xs font-medium uppercase tracking-wide text-gray-500">
            Checked
          </legend>
          {s.checklist.map((item) => (
            <label key={item.key} className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={!!ticked[item.key]}
                onChange={(e) =>
                  setTicked({ ...ticked, [item.key]: e.target.checked })
                }
              />
              <span>{item.label}</span>
            </label>
          ))}
        </fieldset>
      )}

      {s.status !== 'approved' && !correction && (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            disabled={busy || !!notChecked || !!stop}
            title={stop ?? notChecked ?? undefined}
            onClick={() => approve.mutate()}
          >
            {approve.isPending
              ? 'Approving…'
              : s.packByHand || s.releasedByPerson
                ? 'Approve'
                : 'Approve and release to the firm'}
          </Button>
          <Button
            disabled={busy || sent}
            onClick={() => setCorrection({ items: [emptyItem()], dueDate: '' })}
          >
            Ask the client for a correction
          </Button>
        </div>
      )}
      {s.checks && s.status !== 'approved' && (stop || notChecked) && (
        <p className="text-xs text-gray-500">{stop ?? notChecked}.</p>
      )}
      {firm && !correction && (
        <div className="space-y-1">
          <Button
            variant="primary"
            disabled={busy || !!firm.stop}
            onClick={() => release.mutate(firm.askClient)}
          >
            {release.isPending ? 'Working…' : firm.label}
          </Button>
          {(firm.stop ?? firm.warning) && (
            <p className="text-xs text-amber-700">
              {firm.stop ?? firm.warning}
            </p>
          )}
        </div>
      )}
      {s.status === 'approved' && !sent && !correction && (
        <Button
          size="sm"
          disabled={busy}
          onClick={() => setCorrection({ items: [emptyItem()], dueDate: '' })}
        >
          Ask the client for a correction
        </Button>
      )}

      {correction && (
        <div className="space-y-3 rounded-md border border-gray-200 bg-white p-3">
          {correction.items.map((item, n) => {
            const setItem = (patch: Partial<CorrectionItem>) =>
              setCorrection({
                ...correction,
                items: correction.items.map((i, at) =>
                  at === n ? { ...i, ...patch } : i
                ),
              });
            return (
              <div key={n} className="space-y-3 border-b border-gray-100 pb-3">
                <Field
                  label="What needs correcting (the client reads this)"
                  htmlFor={`review-correction-${n}`}
                >
                  <textarea
                    id={`review-correction-${n}`}
                    rows={4}
                    className={inputClass}
                    value={item.message}
                    onChange={(e) => setItem({ message: e.target.value })}
                    placeholder="e.g. Section A3 of the A1002 is not signed. Please sign and date it, have it certified again, and upload a scan of all pages."
                    autoFocus
                  />
                </Field>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field
                    label="The upload replaces (optional)"
                    htmlFor={`review-role-${n}`}
                  >
                    <select
                      id={`review-role-${n}`}
                      className={inputClass}
                      value={item.documentRole}
                      onChange={(e) =>
                        setItem({ documentRole: e.target.value })
                      }
                    >
                      <option value="">
                        Nothing (kept as a task document)
                      </option>
                      {s.replaceableRoles.map((r) => (
                        <option key={r.role} value={r.role}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </Field>
                  {s.severalCorrections && item.documentRole && (
                    <Field
                      label="Only this page or field (optional)"
                      htmlFor={`review-part-${n}`}
                      hint="The document stays; you decide when you accept the page."
                    >
                      <input
                        id={`review-part-${n}`}
                        maxLength={200}
                        className={inputClass}
                        value={item.part}
                        onChange={(e) => setItem({ part: e.target.value })}
                      />
                    </Field>
                  )}
                </div>
                {correction.items.length > 1 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      setCorrection({
                        ...correction,
                        items: correction.items.filter((_, at) => at !== n),
                      })
                    }
                  >
                    Remove
                  </Button>
                )}
              </div>
            );
          })}
          {s.severalCorrections && correction.items.length < 10 && (
            <Button
              size="sm"
              onClick={() =>
                setCorrection({
                  ...correction,
                  items: [...correction.items, emptyItem()],
                })
              }
            >
              Add another correction to the same e-mail
            </Button>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Due (optional)" htmlFor="review-due">
              <input
                id="review-due"
                type="date"
                className={inputClass}
                value={correction.dueDate}
                onChange={(e) =>
                  setCorrection({ ...correction, dueDate: e.target.value })
                }
              />
            </Field>
          </div>
          {s.release.released && !s.release.stoppedAt && (
            <p className="text-xs text-amber-700">
              {s.releasedByPerson
                ? 'The case is with the firm: it stays in its portal as “Versand gesperrt” and keeps its release date. Nobody writes to the firm.'
                : 'The case is with the firm: it is taken out of its portal. Nobody writes to the firm.'}
            </p>
          )}
          <div className="flex gap-2">
            <Button
              variant="primary"
              disabled={busy || correction.items.some((i) => !i.message.trim())}
              onClick={() => ask.mutate(correction)}
            >
              {ask.isPending ? 'Sending…' : 'Send to the client'}
            </Button>
            <Button variant="ghost" onClick={() => setCorrection(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      <div className="grid gap-4 border-t border-gray-100 pt-4 sm:grid-cols-2">
        <div>
          <Field label="Earliest filing date" htmlFor="review-file-from">
            <div className="flex gap-2">
              <input
                id="review-file-from"
                type="date"
                className={inputClass}
                value={fileFromInput}
                disabled={
                  dateLocked || (s.release.released && !s.release.stoppedAt)
                }
                onChange={(e) => setFileFromInput(e.target.value)}
              />
              <Button
                size="sm"
                disabled={
                  busy ||
                  dateLocked ||
                  (s.release.released && !s.release.stoppedAt) ||
                  fileFromInput === (s.fileFrom ?? '')
                }
                onClick={() => fileFrom.mutate(fileFromInput || null)}
              >
                Save
              </Button>
            </div>
          </Field>
          {dateLocked && (
            <p className="mt-1 text-xs text-gray-500">
              A manager decided “Eligible later”, so only a manager can set,
              change or clear this date.
            </p>
          )}
          <p className="mt-1 text-xs text-gray-500">
            {s.packByHand
              ? 'For your reference: this claim is not released automatically.'
              : s.releasedByPerson
                ? `${s.fileFrom ? 'You can release it from this day once it is approved.' : 'Empty: you can release it once it is approved.'}${s.fileFromConfirmSentAt ? ` “Anything changed?” e-mail sent ${formatDate(s.fileFromConfirmSentAt)}.` : s.fileFrom ? ` ${FILE_FROM_MAIL[s.fileFromMail]}${s.fileFromMail === 'confirm' ? ' It waits while something blocks the release.' : ''}` : ''}`
                : s.fileFrom
                  ? `Released on this day once checked. ${s.fileFromConfirmSentAt ? `“Anything changed?” e-mail sent ${formatDate(s.fileFromConfirmSentAt)}.` : FILE_FROM_MAIL[s.fileFromMail]}`
                  : 'Empty: released as soon as it is checked.'}
          </p>
        </div>
        <div>
          <Field label="Replace a document" htmlFor="review-replace-role">
            <div className="flex gap-2">
              <select
                id="review-replace-role"
                className={inputClass}
                value={replaceRole}
                disabled={sent}
                onChange={(e) => setReplaceRole(e.target.value)}
              >
                <option value="">Choose…</option>
                {s.replaceableRoles.map((r) => (
                  <option key={r.role} value={r.role}>
                    {r.label}
                  </option>
                ))}
              </select>
              <label
                className={`inline-flex cursor-pointer items-center gap-1 rounded-md border border-gray-300 px-2.5 py-1.5 text-xs font-medium ${!replaceRole || busy || sent ? 'pointer-events-none opacity-50' : 'hover:bg-gray-50'}`}
              >
                <Upload className="h-3.5 w-3.5" />
                File
                <input
                  type="file"
                  accept="application/pdf,image/jpeg,image/png"
                  className="hidden"
                  onChange={pickReplacement}
                />
              </label>
            </div>
          </Field>
          <p className="mt-1 text-xs text-gray-500">
            E.g. a clearer scan the client e-mailed. A firm pack not yet sent is
            rebuilt.
          </p>
        </div>
      </div>

      {notice && <p className="text-sm text-emerald-700">{notice}</p>}
      {error && <ErrorText error={error} fallback="Could not save" />}
    </div>
  );
}
