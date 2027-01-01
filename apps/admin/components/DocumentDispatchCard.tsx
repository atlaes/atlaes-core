'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, Plus } from 'lucide-react';
import { getDocumentDownloadUrl } from '@/lib/admin-api';
import type { ClientRequest } from '@/lib/client-requests-api';
import {
  getDispatches,
  openDispatchFile,
  recordDispatch,
  setAccessCodeExpiry,
  takeBackDispatch,
  uploadDispatchFile,
  type DispatchChannel,
  type DispatchPage,
  type DispatchRecord,
} from '@/lib/document-dispatches-api';
import {
  CHANNELS,
  accessCodeRange,
  accessCodeWarning,
  candidateKey,
  candidateNote,
  dispatchInput,
  letterOf,
  mailLine,
  mayForward,
  newForm,
  officeDates,
  sentBefore,
  takenBackMessage,
  toggle,
} from '@/lib/document-dispatch-rules';
import { claimTabQuery } from '@/lib/claim-tabs';
import { useAuth } from '@/contexts/AuthContext';
import { ClosedCaseLock } from '@/components/ClosedCaseLock';
import { DocumentViewer, type ViewerDoc } from '@/components/DocumentViewer';
import { todayBerlin } from '@/components/PrivacyRequestsCard';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

/** On a request that has something back: opens the form with it chosen. */
export function ForwardLink({ request }: { request: ClientRequest }) {
  if (!mayForward(request)) return null;
  return (
    <Link
      href={`?forward=${request.id}#forwarded`}
      className="inline-flex items-center rounded-md border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-800 hover:bg-gray-50"
    >
      Mark as forwarded
    </Link>
  );
}

/**
 * Claim page (GPR): what staff sent to the pension office, with the proof.
 * The platform sends nothing itself. Each record makes one draft to the
 * client, which a person sends under Client e-mails.
 *
 * ?forward=<request id>#forwarded opens the form with what that request
 * returned; ?forwardLetter=<letter id>#forwarded for a letter of the office.
 */
export function DocumentDispatchCard({
  claimId,
  wrap,
}: {
  claimId: string;
  wrap: (body: React.ReactNode, action?: React.ReactNode) => React.ReactNode;
}) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['document-dispatches', claimId],
    queryFn: () => getDispatches(claimId),
  });
  const params = useSearchParams();
  const requestId = params.get('forward');
  const letterParam = params.get('forwardLetter');
  // Ignored when it is not a letter of this claim.
  const letterId = query.data ? letterOf(query.data, letterParam) : null;
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    if (requestId || letterId) setAdding(true);
  }, [requestId, letterId]);
  const [notice, setNotice] = useState<string | null>(null);
  const [viewer, setViewer] = useState<ViewerDoc | null>(null);
  const close = () => {
    setAdding(false);
    if (!requestId && !letterParam) return;
    // So that the same link opens the form again.
    const rest = new URLSearchParams(params.toString());
    rest.delete('forward');
    rest.delete('forwardLetter');
    window.history.replaceState(
      null,
      '',
      `?${claimTabQuery(rest.toString(), 'documents')}`
    );
  };
  const saved = (message: string) => {
    setNotice(message);
    close();
    for (const queryKey of [
      ['document-dispatches', claimId],
      ['client-requests', claimId],
      ['admin-client-update-case', claimId],
      ['admin-client-message-context', claimId],
      ['staff-tasks'],
    ])
      queryClient.invalidateQueries({ queryKey });
  };
  const data = query.data;
  if (data && !data.applicable) return null;
  return (
    <>
      {wrap(
        <div className="space-y-3">
          {notice && (
            <p role="status" className="text-sm text-emerald-700">
              {notice}
            </p>
          )}
          {adding && data && (
            <ClosedCaseLock control="clientRequests" note>
              <DispatchFields
                key={`${requestId}-${letterId}`}
                claimId={claimId}
                page={data}
                requestId={requestId}
                letterId={letterId}
                onClose={close}
                onSaved={saved}
              />
            </ClosedCaseLock>
          )}
          {query.isLoading ? (
            <Spinner />
          ) : !data ? (
            <ErrorText
              error={query.error}
              fallback="Could not load what was forwarded"
            />
          ) : data.dispatches.length ? (
            <ul className="divide-y divide-gray-100">
              {data.dispatches.map((d) => (
                <DispatchRow
                  key={d.id}
                  claimId={claimId}
                  record={d}
                  onSaved={saved}
                  onPreview={setViewer}
                />
              ))}
            </ul>
          ) : (
            <p className="text-sm text-gray-500">
              Nothing is recorded as forwarded yet.
            </p>
          )}
        </div>,
        !adding && data && (
          <ClosedCaseLock control="clientRequests">
            <Button
              size="sm"
              onClick={() => {
                setNotice(null);
                setAdding(true);
              }}
            >
              <Plus className="h-3.5 w-3.5" />
              Mark as forwarded
            </Button>
          </ClosedCaseLock>
        )
      )}
      <DocumentViewer doc={viewer} onClose={() => setViewer(null)} />
    </>
  );
}

function DispatchRow({
  claimId,
  record: d,
  onSaved,
  onPreview,
}: {
  claimId: string;
  record: DispatchRecord;
  onSaved: (message: string) => void;
  onPreview: (doc: ViewerDoc) => void;
}) {
  const [reason, setReason] = useState<string | null>(null);
  const takeBack = useMutation({
    mutationFn: () => takeBackDispatch(claimId, d.id, reason!.trim()),
    onSuccess: (result) => onSaved(takenBackMessage(result)),
  });
  const [expiry, setExpiry] = useState<string | null>(null);
  const saveExpiry = useMutation({
    mutationFn: () => setAccessCodeExpiry(claimId, d.id, expiry || null),
    onSuccess: () => {
      setExpiry(null);
      onSaved('Saved. No deadline, task or e-mail changed.');
    },
  });
  const dates = officeDates(d, formatDate);
  const late = accessCodeWarning(d.forwardedOn, d.accessCodeExpiresOn);
  const mail = mailLine(d);
  const file = (
    f: { documentId: string; fileName: string; fileType: string | null },
    own: boolean
  ) => (
    <Button
      key={f.documentId}
      size="sm"
      onClick={() =>
        onPreview({
          title: f.fileName,
          fileType: f.fileType,
          load: () =>
            own
              ? openDispatchFile(claimId, f.documentId)
              : getDocumentDownloadUrl(claimId, f.documentId),
        })
      }
    >
      <Eye className="h-3.5 w-3.5" />
      {f.fileName}
    </Button>
  );
  return (
    <li className={`space-y-2 py-3 ${d.voidedAt ? 'opacity-60' : ''}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <p className="text-sm font-medium text-gray-900">
          {formatDate(d.forwardedOn)} · {d.pensionOffice} · {d.channelLabel}
        </p>
        <StatusDot tone={d.voidedAt ? 'neutral' : mail.tone}>
          {d.voidedAt ? 'Taken back' : mail.text}
        </StatusDot>
      </div>
      {d.voidReason && (
        <p className="text-sm text-gray-900">
          Recorded in error: {d.voidReason}
        </p>
      )}
      <ol className="list-decimal space-y-1 pl-5 text-sm text-gray-900">
        {d.items.map((i, n) => (
          <li key={n}>
            <span className="mr-2">
              {i.label}
              {i.version ? ` (version ${i.version})` : ''}
            </span>
            {i.documentId && i.fileName
              ? file(
                  {
                    documentId: i.documentId,
                    fileName: i.fileName,
                    fileType: i.fileType,
                  },
                  i.source === 'upload'
                )
              : i.fileName}
            {i.answer && (
              <span className="mt-1 block whitespace-pre-wrap break-words rounded-md bg-gray-50 px-3 py-2">
                {i.answer}
              </span>
            )}
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600">
        Confirmation: {d.proofs.map((p) => file(p, true))}
      </div>
      <p className="text-xs text-gray-600">
        {[
          `Sent by ${d.submittedBy}`,
          d.officeReference && `reference ${d.officeReference}`,
          `recorded ${formatDate(d.recordedAt, true)}${d.recordedBy ? ` by ${d.recordedBy}` : ''}`,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {dates && <p className="text-xs text-gray-600">{dates}</p>}
      {late && <p className="text-sm text-amber-900">{late}</p>}
      {d.notes && (
        <p className="whitespace-pre-wrap break-words text-sm text-gray-700">
          {d.notes}
        </p>
      )}
      {!d.voidedAt && (
        <ClosedCaseLock control="clientRequests">
          {expiry !== null && (
            <form
              className="mb-2 space-y-3 rounded-md border border-gray-200 p-3"
              onSubmit={(e) => {
                e.preventDefault();
                saveExpiry.mutate();
              }}
            >
              <Field
                label="Portal access code expires on"
                htmlFor={`access-code-${d.id}`}
                hint="Not the reply deadline. Leave it empty to clear it."
              >
                <input
                  id={`access-code-${d.id}`}
                  type="date"
                  {...accessCodeRange(todayBerlin())}
                  className={inputClass}
                  value={expiry}
                  onChange={(e) => setExpiry(e.target.value)}
                />
              </Field>
              {saveExpiry.isError && (
                <ErrorText error={saveExpiry.error} fallback="Could not save" />
              )}
              <div className="flex gap-2">
                <Button type="submit" size="sm" disabled={saveExpiry.isPending}>
                  Save
                </Button>
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => setExpiry(null)}
                >
                  Cancel
                </Button>
              </div>
            </form>
          )}
          {reason === null ? (
            <div className="flex flex-wrap gap-2">
              {expiry === null && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setExpiry(d.accessCodeExpiresOn ?? '')}
                >
                  {d.accessCodeExpiresOn
                    ? 'Correct access code expiry'
                    : 'Add access code expiry'}
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => setReason('')}>
                Recorded in error
              </Button>
            </div>
          ) : (
            <form
              className="space-y-3 rounded-md border border-gray-200 p-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (reason.trim()) takeBack.mutate();
              }}
            >
              <Field
                label="What is wrong"
                htmlFor={`take-back-${d.id}`}
                hint="The record stays in the list. An e-mail draft that is not sent is dropped. The request and the step with the office that it settled are open again."
              >
                <input
                  id={`take-back-${d.id}`}
                  className={inputClass}
                  maxLength={1000}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </Field>
              {takeBack.isError && (
                <ErrorText error={takeBack.error} fallback="Could not save" />
              )}
              <div className="flex gap-2">
                <Button
                  type="submit"
                  size="sm"
                  disabled={!reason.trim() || takeBack.isPending}
                >
                  Take back
                </Button>
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => setReason(null)}
                >
                  Cancel
                </Button>
              </div>
            </form>
          )}
        </ClosedCaseLock>
      )}
    </li>
  );
}

function DispatchFields({
  claimId,
  page,
  requestId,
  letterId,
  onClose,
  onSaved,
}: {
  claimId: string;
  page: DispatchPage;
  requestId: string | null;
  letterId: string | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { user } = useAuth();
  const [form, setForm] = useState(() =>
    newForm(crypto.randomUUID(), page, {
      requestId,
      letterId,
      userId: user?.id,
    })
  );
  const set = (over: Partial<typeof form>) =>
    setForm((f) => ({ ...f, ...over }));
  const today = todayBerlin();
  const ready = dispatchInput(form, page, today);
  const expired = accessCodeWarning(form.forwardedOn, form.accessCodeExpiresOn);
  const again = sentBefore(form, page.candidates);
  const add = useMutation({
    mutationFn: async (v: { files: File[]; purpose: 'proof' | 'sent' }) => {
      for (const file of v.files) {
        const up = await uploadDispatchFile(claimId, file, v.purpose);
        setForm((f) => {
          const list = v.purpose === 'proof' ? f.proofs : f.uploads;
          if (list.some((x) => x.documentId === up.documentId)) return f;
          return v.purpose === 'proof'
            ? { ...f, proofs: [...f.proofs, up] }
            : { ...f, uploads: [...f.uploads, { ...up, label: '' }] };
        });
      }
    },
  });
  const save = useMutation({
    mutationFn: () => {
      if (!('input' in ready)) throw new Error(ready.missing);
      return recordDispatch(claimId, ready.input);
    },
    onSuccess: ({ repeated }) =>
      onSaved(
        repeated
          ? 'This was recorded already. Nothing was added.'
          : 'Recorded. The e-mail to the client is a draft under Client e-mails.'
      ),
  });
  const picker = (purpose: 'proof' | 'sent', id: string) => (
    <input
      id={id}
      type="file"
      multiple
      accept="application/pdf,image/jpeg,image/png"
      className="block w-full text-sm"
      disabled={add.isPending}
      onChange={(e) => {
        const files = Array.from(e.target.files ?? []);
        e.target.value = '';
        if (files.length) add.mutate({ files, purpose });
      }}
    />
  );
  return (
    <form
      className="space-y-4 rounded-md border border-gray-200 bg-white p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if ('input' in ready) save.mutate();
      }}
    >
      <p className="text-xs text-gray-600">
        For documents you have already sent. Nothing is sent from here, and the
        copy for the law firm stays a separate step you do yourself.
      </p>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-xs font-medium uppercase tracking-wide text-gray-500">
          What was sent
        </legend>
        {page.candidates.map((c) => {
          const key = candidateKey(c);
          const label = form.chosen[key];
          return (
            <div key={key} className="space-y-1">
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={label !== undefined}
                  onChange={() => setForm((f) => toggle(f, c))}
                />
                <span className="min-w-0 break-words">
                  {c.fileName ?? `Written answer: ${c.answer}`}
                  <span className="block text-xs text-gray-500">
                    {candidateNote(c, formatDate)}
                  </span>
                </span>
              </label>
              {label !== undefined && (
                <input
                  aria-label={`What ${c.fileName ?? 'the answer'} is, for the client`}
                  placeholder="In plain English, such as birth certificate"
                  className={`${inputClass} ml-6 w-auto`}
                  maxLength={120}
                  value={label}
                  onChange={(e) =>
                    set({ chosen: { ...form.chosen, [key]: e.target.value } })
                  }
                />
              )}
            </div>
          );
        })}
        {form.uploads.map((u) => (
          <div key={u.documentId} className="space-y-1 text-sm">
            <span className="flex items-center gap-2">
              {u.fileName}
              <Button
                size="sm"
                type="button"
                variant="ghost"
                aria-label={`Take out ${u.fileName}`}
                onClick={() =>
                  set({
                    uploads: form.uploads.filter(
                      (x) => x.documentId !== u.documentId
                    ),
                  })
                }
              >
                Take out
              </Button>
            </span>
            <input
              aria-label={`What ${u.fileName} is, for the client`}
              placeholder="In plain English, such as V0805 form"
              className={inputClass}
              maxLength={120}
              value={u.label}
              onChange={(e) =>
                set({
                  uploads: form.uploads.map((x) =>
                    x.documentId === u.documentId
                      ? { ...x, label: e.target.value }
                      : x
                  ),
                })
              }
            />
          </div>
        ))}
        <Field
          label="Sent, but not in this list"
          htmlFor="forwarded-other"
          hint="PDF, JPG or PNG, up to 10 MB each. The names above are what the client reads."
        >
          {picker('sent', 'forwarded-other')}
        </Field>
      </fieldset>
      {!!again.length && (
        <label className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={form.sentAgain}
            onChange={(e) => set({ sentAgain: e.target.checked })}
          />
          {again.length === 1 ? 'One document was' : `${again.length} were`}{' '}
          forwarded before. It really was sent once more.
        </label>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label="Day it was sent"
          htmlFor="forwarded-on"
          hint="The real day, also when you enter it later."
        >
          <input
            id="forwarded-on"
            type="date"
            min={page.firstDay ?? undefined}
            max={today}
            className={inputClass}
            value={form.forwardedOn}
            onChange={(e) => set({ forwardedOn: e.target.value })}
          />
        </Field>
        <Field label="How" htmlFor="forwarded-channel">
          <select
            id="forwarded-channel"
            className={inputClass}
            value={form.channel}
            onChange={(e) =>
              set({ channel: e.target.value as DispatchChannel | '' })
            }
          >
            <option value="">Choose</option>
            {CHANNELS.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </Field>
        {!!page.letters.length && (
          <Field
            label="Answers this letter (optional)"
            htmlFor="forwarded-letter"
          >
            <select
              id="forwarded-letter"
              className={inputClass}
              value={form.letterId ?? ''}
              onChange={(e) => set({ letterId: e.target.value || null })}
            >
              <option value="">None</option>
              {page.letters.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}, {formatDate(l.receivedOn)}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field
          label="Portal access code expires on (optional)"
          htmlFor="forwarded-access-code"
          hint={
            page.officeAction
              ? `Not the reply deadline, which is ${formatDate(page.officeAction.dueDate)}.`
              : 'Not the reply deadline.'
          }
        >
          <input
            id="forwarded-access-code"
            type="date"
            {...accessCodeRange(today)}
            className={inputClass}
            value={form.accessCodeExpiresOn}
            onChange={(e) => set({ accessCodeExpiresOn: e.target.value })}
          />
          {expired && (
            <span role="status" className="mt-1 block text-sm text-amber-900">
              {expired}
            </span>
          )}
        </Field>
        <Field label="Office" htmlFor="forwarded-office">
          <input
            id="forwarded-office"
            className={inputClass}
            maxLength={255}
            value={form.pensionOffice}
            onChange={(e) => set({ pensionOffice: e.target.value })}
          />
        </Field>
        <Field label="Sent by" htmlFor="forwarded-by">
          <select
            id="forwarded-by"
            className={inputClass}
            value={form.submittedBy}
            onChange={(e) => set({ submittedBy: e.target.value })}
          >
            <option value="">Choose</option>
            {page.people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field
          label="Submission confirmation"
          htmlFor="forwarded-proof"
          hint="Such as S8003, or the proof of posting."
        >
          {picker('proof', 'forwarded-proof')}
          {form.proofs.map((p) => (
            <span key={p.documentId} className="mt-1 block text-sm">
              {p.fileName}
            </span>
          ))}
        </Field>
        <Field
          label="Reference on the confirmation (optional)"
          htmlFor="forwarded-reference"
        >
          <input
            id="forwarded-reference"
            className={inputClass}
            maxLength={200}
            value={form.officeReference}
            onChange={(e) => set({ officeReference: e.target.value })}
          />
        </Field>
      </div>
      <Field label="Note for the team (optional)" htmlFor="forwarded-notes">
        <textarea
          id="forwarded-notes"
          rows={2}
          className={inputClass}
          maxLength={2000}
          value={form.notes}
          onChange={(e) => set({ notes: e.target.value })}
        />
      </Field>
      {page.officeAction && (
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={form.officeActionDone}
            onChange={(e) => set({ officeActionDone: e.target.checked })}
          />
          <span>
            This is everything the office asked for. Close the step “
            {page.officeAction.label}”, due{' '}
            {formatDate(page.officeAction.dueDate)}.
          </span>
        </label>
      )}
      {add.isPending && <p className="text-sm text-gray-600">Uploading…</p>}
      {add.isError && (
        <ErrorText error={add.error} fallback="Could not upload the file" />
      )}
      {save.isError && (
        <ErrorText
          error={save.error}
          fallback="Could not save. Try again: it is recorded only once."
        />
      )}
      {'missing' in ready && (
        <p className="text-xs text-gray-600">{ready.missing}</p>
      )}
      <div className="flex gap-2">
        <Button
          type="submit"
          variant="primary"
          disabled={!('input' in ready) || add.isPending || save.isPending}
        >
          {save.isPending ? 'Saving…' : 'Mark as forwarded'}
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
