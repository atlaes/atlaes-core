'use client';

import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, Plus } from 'lucide-react';
import {
  askClient,
  changeRequest,
  getClientRequests,
  getSuggestedDate,
  uploadRequestForm,
  type ClientRequest,
  type RequestAccepts,
} from '@/lib/client-requests-api';
import {
  ACCEPTS_CHOICES,
  lateDateText,
  ACCEPTS_LABEL,
  askInput,
  changeOf,
  dateLine,
  emptyItem,
  eventLine,
  filesToCheck,
  isActive,
  mailNote,
  mailStart,
  mayMakeCurrent,
  mayRemoveFile,
  requestGroups,
  requestState,
  type AskForm,
  type AskItem,
  type RowForm,
} from '@/lib/client-request-rules';
import { getDocumentReminders } from '@/lib/document-reminders-api';
import {
  nextText,
  requestMessages,
  requestReminder,
  sentText,
  type RemindersView,
} from '@/lib/document-reminder-rules';
import { getDocumentDownloadUrl } from '@/lib/admin-api';
import { getMessageContext } from '@/lib/client-emails-api';
import { emptyPromise, promiseView } from '@/lib/promise-rules';
import { packKeptText } from '@/lib/correction-hold-rules';
import { ClosedCaseLock } from '@/components/ClosedCaseLock';
import { ForwardLink } from '@/components/DocumentDispatchCard';
import { ReminderPanel } from '@/components/DocumentRemindersCard';
import { PromisedDate } from '@/components/DraftAids';
import { todayBerlin } from '@/components/PrivacyRequestsCard';
import { DocumentViewer, type ViewerDoc } from '@/components/DocumentViewer';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

/**
 * Claim page (GPR): everything the client was asked for, each settled on
 * its own, with what came back and earlier versions of the documents.
 * Corrections are asked in the ATLAES check and appear here as well.
 *
 * A link /claims/<id>?askLetter=<letter id>#client-requests opens the form
 * for what a letter of the office asks for.
 */
export function ClientRequestsCard({
  claimId,
  wrap,
}: {
  claimId: string;
  wrap: (body: React.ReactNode, action?: React.ReactNode) => React.ReactNode;
}) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['client-requests', claimId],
    queryFn: () => getClientRequests(claimId),
  });
  const remindersKey = ['admin-claim', claimId, 'document-reminders'];
  const reminders = useQuery({
    queryKey: remindersKey,
    queryFn: () => getDocumentReminders(claimId),
    enabled: !!query.data?.applicable,
  });
  const messages = requestMessages(reminders.data);
  const letterId = useSearchParams().get('askLetter');
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (letterId) setAsking(true);
  }, [letterId]);
  const [notice, setNotice] = useState<string | null>(null);
  const [viewer, setViewer] = useState<ViewerDoc | null>(null);
  const saved = (message: string) => {
    setNotice(message);
    for (const queryKey of [
      ['client-requests', claimId],
      ['admin-claim', claimId],
      ['admin-claim-review', claimId],
      ['staff-tasks'],
      remindersKey,
    ])
      queryClient.invalidateQueries({ queryKey });
  };
  const preview = (documentId: string, fileName: string, fileType: string) =>
    setViewer({
      title: fileName,
      fileType,
      load: () => getDocumentDownloadUrl(claimId, documentId),
    });

  const data = query.data;
  if (data && !data.applicable) return null;
  const { active, done } = requestGroups(data?.requests ?? []);
  const row = (r: ClientRequest) => (
    <RequestRow
      key={`${r.id}-${r.round}-${r.state}`}
      request={r}
      claimId={claimId}
      reminders={reminders.data}
      onSaved={saved}
      onPreview={preview}
    />
  );
  return (
    <>
      {wrap(
        <div className="space-y-3">
          {notice && (
            <p role="status" className="text-sm text-emerald-700">
              {notice}
            </p>
          )}
          {asking && data && (
            <AskFields
              claimId={claimId}
              letterId={letterId}
              roles={data.documentRoles}
              onClose={() => setAsking(false)}
              onSaved={(message) => {
                setAsking(false);
                saved(message);
              }}
            />
          )}
          {query.isLoading ? (
            <Spinner />
          ) : !data ? (
            <ErrorText
              error={query.error}
              fallback="Could not load the requests"
            />
          ) : active.length ? (
            <>
              {!!messages.length && (
                <p className="text-xs text-gray-600">
                  {sentText(messages, formatDate)}
                </p>
              )}
              <ul className="divide-y divide-gray-100">{active.map(row)}</ul>
            </>
          ) : (
            <p className="text-sm text-gray-500">
              Nothing is asked of the client at the moment.
            </p>
          )}
          {!!done.length && (
            <details>
              <summary className="cursor-pointer text-sm text-gray-600">
                Settled requests ({done.length})
              </summary>
              <ul className="mt-2 divide-y divide-gray-100">{done.map(row)}</ul>
            </details>
          )}
          {!!data?.versions.length && (
            <details>
              <summary className="cursor-pointer text-sm text-gray-600">
                Earlier document versions ({data.versions.length})
              </summary>
              <p className="mt-2 text-xs text-gray-500">
                Replaced files, for staff only. Packs and the client’s account
                use the current version.
              </p>
              <ul className="mt-1 divide-y divide-gray-100">
                {data.versions.map((v) => (
                  <li
                    key={v.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                  >
                    <span className="min-w-0 break-words">
                      {v.documentLabel}: {v.fileName}
                      <span className="block text-xs text-gray-500">
                        Replaced {formatDate(v.supersededAt, true)}
                        {v.supersededBy ? ` by ${v.supersededBy}` : ''}
                        {v.reason ? ` · ${v.reason}` : ''}
                      </span>
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        preview(v.documentId, v.fileName, v.fileType)
                      }
                    >
                      <Eye className="h-3.5 w-3.5" />
                      Preview
                    </Button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>,
        !asking && data && (
          <ClosedCaseLock control="clientRequests">
            <Button
              size="sm"
              onClick={() => {
                setNotice(null);
                setAsking(true);
              }}
            >
              <Plus className="h-3.5 w-3.5" />
              Request information or documents
            </Button>
          </ClosedCaseLock>
        )
      )}
      <DocumentViewer doc={viewer} onClose={() => setViewer(null)} />
    </>
  );
}

const FORM_COPY: Record<
  RowForm['kind'],
  { title: string; label: string; save: string }
> = {
  accept: { title: 'Accept', label: 'Note (optional)', save: 'Accept' },
  close: {
    title: 'Close without it',
    label: 'Why is it not needed any more',
    save: 'Close request',
  },
  reopen: {
    title: 'Ask again',
    label: 'What is still missing (the client reads this)',
    save: 'Send back to the client',
  },
  remove: {
    title: 'Take out this file',
    label: 'Why it is wrong',
    save: 'Take out',
  },
  dates: { title: 'Change dates', label: 'Reason', save: 'Save dates' },
  help: {
    title: 'Help given',
    label: 'What was agreed',
    save: 'Mark as helped',
  },
  more_time: {
    title: 'Settle the client’s date',
    label: 'What was agreed',
    save: 'Save',
  },
};

function RequestRow({
  request: r,
  claimId,
  reminders,
  onSaved,
  onPreview,
}: {
  request: ClientRequest;
  claimId: string;
  reminders: RemindersView | undefined;
  onSaved: (message: string) => void;
  onPreview: (documentId: string, fileName: string, fileType: string) => void;
}) {
  const [form, setForm] = useState<RowForm | null>(null);
  const change = form && changeOf(form);
  const save = useMutation({
    mutationFn: () => changeRequest(r.id, change!),
    onSuccess: (result) => {
      const mailed = r.kind === 'correction' && form?.kind === 'reopen';
      setForm(null);
      onSaved(
        mailed
          ? mailNote(result, true)
          : // This card is on GPR claims only.
            ['Saved.', result.kept && packKeptText(result.kept, true)]
              .filter(Boolean)
              .join(' ')
      );
    },
  });
  const open = (next: RowForm) => {
    save.reset();
    setForm(next);
  };
  const state = requestState(r, formatDate);
  const dates = dateLine(r, formatDate);
  const files = filesToCheck(r);
  const answers = r.history.filter(
    (e) => e.action === 'answered' && e.round === r.round
  );
  const id = `request-${r.id}`;
  const reminder = requestReminder(reminders, r.id);
  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <p className="min-w-0 text-xs text-gray-500">
          {[
            r.kindLabel,
            r.documentLabel,
            r.part && `only ${r.part}`,
            ACCEPTS_LABEL[r.accepts],
            r.formFileName && `form ${r.formFileName}`,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        <StatusDot tone={state.tone}>{state.text}</StatusDot>
      </div>
      <p className="whitespace-pre-wrap break-words text-sm font-medium text-gray-900">
        {r.text}
      </p>
      {r.reopenReason && (
        <p className="whitespace-pre-wrap break-words text-sm text-gray-900">
          Asked again: {r.reopenReason}
        </p>
      )}
      {r.closeReason && !isActive(r) && (
        <p className="text-sm text-gray-600">{r.closeReason}</p>
      )}
      {r.importNote && (
        <p className="text-sm text-amber-900">
          Taken over from the old task with values that could not be read:{' '}
          {r.importNote}
        </p>
      )}
      {dates && <p className="text-xs text-gray-600">{dates}</p>}
      {reminders && reminder && (
        <details>
          <summary className="cursor-pointer text-xs text-gray-600">
            Reminders:{' '}
            {nextText(reminder.item, reminders, reminder.startsOn, formatDate)}
          </summary>
          <div className="mt-2 text-sm text-gray-700">
            <ReminderPanel
              claimId={claimId}
              item={reminder.item}
              view={reminders}
              startsOn={reminder.startsOn}
              onSaved={() => onSaved('Saved.')}
            />
          </div>
        </details>
      )}
      {r.clientDateTooLate && (
        <p
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900"
        >
          {lateDateText(r, formatDate)}
        </p>
      )}
      {isActive(r) && r.lateForOffice && (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          The client expects to be later than the office deadline. Nothing was
          asked of the office.
        </p>
      )}
      {isActive(r) && r.helpAskedAt && (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          The client asked for help on {formatDate(r.helpAskedAt, true)}.
          {r.history
            .filter((e) => e.action === 'help_asked' && e.text)
            .slice(-1)
            .map((e) => (
              <span key={e.at} className="mt-1 block whitespace-pre-wrap">
                “{e.text}”
              </span>
            ))}
        </p>
      )}
      {answers.map((a) => (
        <p
          key={a.at}
          className="whitespace-pre-wrap break-words rounded-md bg-gray-50 px-3 py-2 text-sm text-gray-900"
        >
          {a.text}
        </p>
      ))}
      {!!files.length && (
        <div className="flex flex-wrap gap-2">
          {files.map((f) => (
            <span key={f.documentId} className="inline-flex items-center">
              <Button
                size="sm"
                onClick={() => onPreview(f.documentId, f.fileName, f.fileType)}
              >
                <Eye className="h-3.5 w-3.5" />
                {f.fileName}
              </Button>
              {!form && mayRemoveFile(r) && (
                <ClosedCaseLock control="clientRequests">
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Take out ${f.fileName}`}
                    onClick={() =>
                      open({
                        kind: 'remove',
                        text: '',
                        documentId: f.documentId,
                        fileName: f.fileName,
                      })
                    }
                  >
                    Take out
                  </Button>
                </ClosedCaseLock>
              )}
            </span>
          ))}
        </div>
      )}

      <ClosedCaseLock control="clientRequests">
        {!form && (
          <div className="flex flex-wrap gap-2">
            <ForwardLink request={r} />
            {r.accepts === 'questions' && (
              <a href="#kontenklaerung" className="text-sm underline">
                Continue under “Kontenklärung”
              </a>
            )}
            {r.accepts === 'children' && (
              <a href="#child-raising" className="text-xs underline">
                Check the answers under “Raising children (V0800)”
              </a>
            )}
            {r.state === 'received' &&
              !['questions', 'children'].includes(r.accepts) && (
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() =>
                    open({ kind: 'accept', text: '', makeCurrent: false })
                  }
                >
                  Accept
                </Button>
              )}
            {r.state !== 'open' &&
              !['signature', 'questions', 'children'].includes(r.accepts) && (
                <Button
                  size="sm"
                  onClick={() =>
                    open({
                      kind: 'reopen',
                      text: '',
                      part: r.part ?? '',
                      dueDate: '',
                      ...(r.kind !== 'correction' && {
                        officeDeadline: r.firstOfficeDeadline ?? '',
                      }),
                    })
                  }
                >
                  Ask again
                </Button>
              )}
            {isActive(r) && r.helpAskedAt && (
              <Button
                size="sm"
                onClick={() => open({ kind: 'help', text: '' })}
              >
                Help given
              </Button>
            )}
            {r.state === 'open' && r.expectedDate && (
              <Button
                size="sm"
                onClick={() => open({ kind: 'more_time', text: '' })}
              >
                Settle the client’s date
              </Button>
            )}
            {isActive(r) && (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    open({
                      kind: 'dates',
                      text: '',
                      dueDate: r.dueDate ?? '',
                      officeDeadline: r.firstOfficeDeadline ?? '',
                    })
                  }
                >
                  Change dates
                </Button>
                {r.accepts !== 'questions' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => open({ kind: 'close', text: '' })}
                  >
                    Close without it
                  </Button>
                )}
              </>
            )}
          </div>
        )}
        {form && (
          <form
            className="space-y-3 rounded-md border border-gray-200 bg-white p-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (change) save.mutate();
            }}
          >
            <p className="text-sm font-medium text-gray-900">
              {FORM_COPY[form.kind].title}
              {form.kind === 'remove' && `: ${form.fileName}`}
            </p>
            {form.kind === 'remove' && (
              <p className="text-xs text-gray-500">
                It also leaves the claim’s documents if it is there. It is kept
                as an earlier version. If the law firm has downloaded the pack,
                the case is then put on hold until its answer is recorded.
              </p>
            )}
            {form.kind === 'accept' && mayMakeCurrent(r) && (
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={form.makeCurrent}
                  onChange={(e) =>
                    setForm({ ...form, makeCurrent: e.target.checked })
                  }
                />
                <span>
                  Use what was sent in place of the claim’s{' '}
                  {r.documentLabel ?? 'document'}
                  <span className="block text-xs text-gray-500">
                    The whole document is replaced, not only a page. The one
                    there now is kept as an earlier version. If the law firm has
                    downloaded the pack, the case is put on hold until its
                    answer is recorded.
                  </span>
                </span>
              </label>
            )}
            <Field
              label={FORM_COPY[form.kind].label}
              htmlFor={`${id}-text`}
              hint={
                form.kind === 'reopen' && r.kind === 'correction'
                  ? 'The client gets an e-mail with this text.'
                  : form.kind === 'reopen'
                    ? 'It is shown in the client’s account. No e-mail is sent.'
                    : undefined
              }
            >
              <textarea
                id={`${id}-text`}
                rows={2}
                required={form.kind !== 'accept'}
                maxLength={form.kind === 'reopen' ? 2000 : 1000}
                className={inputClass}
                value={form.text}
                onChange={(e) => setForm({ ...form, text: e.target.value })}
              />
            </Field>
            {(form.kind === 'reopen' || form.kind === 'dates') && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field
                  label="Client’s date (optional)"
                  htmlFor={`${id}-due`}
                  hint={
                    form.kind === 'dates' && reminder
                      ? 'Reminders not sent yet follow this date.'
                      : undefined
                  }
                >
                  <input
                    id={`${id}-due`}
                    type="date"
                    className={inputClass}
                    value={form.dueDate}
                    onChange={(e) =>
                      setForm({ ...form, dueDate: e.target.value })
                    }
                  />
                </Field>
                {form.officeDeadline !== undefined && (
                  <Field
                    label="Office deadline (optional)"
                    htmlFor={`${id}-office`}
                    hint={
                      r.officeDeadline === r.firstOfficeDeadline
                        ? 'Not shown to the client.'
                        : `Not shown to the client. This is the date of the first letter; now ${r.officeDeadline ? formatDate(r.officeDeadline) : 'none'} counts, of a newer one.`
                    }
                  >
                    <input
                      id={`${id}-office`}
                      type="date"
                      className={inputClass}
                      value={form.officeDeadline}
                      onChange={(e) =>
                        setForm({ ...form, officeDeadline: e.target.value })
                      }
                    />
                  </Field>
                )}
                {form.kind === 'reopen' && r.documentRole && (
                  <Field
                    label="Only this page or field (optional)"
                    htmlFor={`${id}-part`}
                  >
                    <input
                      id={`${id}-part`}
                      maxLength={200}
                      className={inputClass}
                      value={form.part}
                      onChange={(e) =>
                        setForm({ ...form, part: e.target.value })
                      }
                    />
                  </Field>
                )}
              </div>
            )}
            <FormButtons
              label={FORM_COPY[form.kind].save}
              pending={save.isPending}
              disabled={!change}
              onClose={() => setForm(null)}
            />
            {save.isError && (
              <ErrorText error={save.error} fallback="Could not save" />
            )}
          </form>
        )}
      </ClosedCaseLock>

      <details>
        <summary className="cursor-pointer text-xs text-gray-500">
          History
        </summary>
        <ul className="mt-1 space-y-1 text-xs text-gray-600">
          {r.history.map((e, i) => (
            <li key={`${e.at}-${i}`}>
              {eventLine(e, formatDate)}
              {e.text && (
                <span className="block whitespace-pre-wrap pl-3">{e.text}</span>
              )}
            </li>
          ))}
        </ul>
      </details>
    </li>
  );
}

function FormButtons({
  label,
  pending,
  disabled,
  onClose,
}: {
  label: string;
  pending: boolean;
  disabled: boolean;
  onClose: () => void;
}) {
  return (
    <div className="flex gap-2">
      <Button variant="primary" type="submit" disabled={pending || disabled}>
        {pending ? 'Saving…' : label}
      </Button>
      <Button variant="ghost" type="button" onClick={onClose}>
        Cancel
      </Button>
    </div>
  );
}

export function AskFields({
  claimId,
  letterId,
  letterAction,
  roles,
  onClose,
  onSaved,
}: {
  claimId: string;
  letterId: string | null;
  /** The kind of action the letter gets for it. */
  letterAction?: string;
  roles: { role: string; label: string }[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [form, setForm] = useState<AskForm>({
    items: [emptyItem()],
    dueDate: '',
    officeDeadline: '',
    letterId,
    form: null,
    mail: null,
  });
  const set = (patch: Partial<AskForm>) => setForm((f) => ({ ...f, ...patch }));
  const setItem = (at: number, patch: Partial<AskItem>) =>
    set({
      items: form.items.map((i, n) => (n === at ? { ...i, ...patch } : i)),
    });
  const context = useQuery({
    queryKey: ['client-message-context', claimId],
    queryFn: () => getMessageContext(claimId),
  });
  const upload = useMutation({
    mutationFn: (file: File) => uploadRequestForm(claimId, file),
    onSuccess: ({ documentId, fileName }) =>
      set({ form: { documentId, fileName } }),
  });
  const suggested = useQuery({
    queryKey: ['client-request-date', claimId, form.officeDeadline],
    queryFn: () => getSuggestedDate(claimId, form.officeDeadline),
  });
  const usual = suggested.data?.suggestedDate;
  const next = context.data?.nextUpdate;
  const promise = form.mail?.promise ?? emptyPromise;
  const input = askInput(
    form,
    form.mail && next
      ? promiseView(promise, form.mail, next, todayBerlin()).answer
      : undefined
  );
  const save = useMutation({
    mutationFn: () => askClient(claimId, { ...input!, letterAction }),
    onSuccess: (r) => onSaved(mailNote(r, !!input?.message)),
  });
  return (
    <form
      className="space-y-4 rounded-md border border-gray-200 bg-white p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (input) save.mutate();
      }}
    >
      {letterId && (
        <p className="text-xs text-gray-500">
          The request is kept with the letter of the office you came from.
        </p>
      )}
      {form.items.map((item, n) => {
        const id = (field: string) => `client-ask-${n}-${field}`;
        return (
          <fieldset key={n} className="space-y-3 border-b border-gray-100 pb-4">
            <legend className="mb-1 text-xs font-medium text-gray-500">
              Request {n + 1}
            </legend>
            <Field
              label="What the client should send (the client reads this)"
              htmlFor={id('text')}
            >
              <textarea
                id={id('text')}
                rows={3}
                required
                maxLength={2000}
                className={inputClass}
                value={item.text}
                onChange={(e) => setItem(n, { text: e.target.value })}
              />
            </Field>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Answer with" htmlFor={id('accepts')}>
                <select
                  id={id('accepts')}
                  className={inputClass}
                  value={item.accepts}
                  onChange={(e) =>
                    setItem(n, { accepts: e.target.value as RequestAccepts })
                  }
                >
                  {ACCEPTS_CHOICES.map(({ value, label }) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="About (optional)" htmlFor={id('role')}>
                <select
                  id={id('role')}
                  className={inputClass}
                  value={item.documentRole}
                  onChange={(e) => setItem(n, { documentRole: e.target.value })}
                >
                  <option value="">No document of the claim</option>
                  {roles.map((r) => (
                    <option key={r.role} value={r.role}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </Field>
              {item.documentRole && (
                <Field
                  label="Only this page or field (optional)"
                  htmlFor={id('part')}
                >
                  <input
                    id={id('part')}
                    maxLength={200}
                    className={inputClass}
                    value={item.part}
                    onChange={(e) => setItem(n, { part: e.target.value })}
                  />
                </Field>
              )}
            </div>
            {form.items.length > 1 && (
              <Button
                size="sm"
                variant="ghost"
                type="button"
                onClick={() =>
                  set({ items: form.items.filter((_, i) => i !== n) })
                }
              >
                Remove request {n + 1}
              </Button>
            )}
          </fieldset>
        );
      })}
      {form.items.length < 10 && (
        <Button
          size="sm"
          type="button"
          onClick={() => set({ items: [...form.items, emptyItem()] })}
        >
          <Plus className="h-3.5 w-3.5" />
          Add another request
        </Button>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Client’s date (optional)" htmlFor="client-ask-due">
          <input
            id="client-ask-due"
            type="date"
            className={inputClass}
            value={form.dueDate}
            onChange={(e) => set({ dueDate: e.target.value })}
          />
          {usual && usual !== form.dueDate && (
            <Button
              size="sm"
              variant="ghost"
              type="button"
              onClick={() => set({ dueDate: usual })}
            >
              Use {formatDate(usual)}
            </Button>
          )}
          {suggested.data?.staffFirst && (
            <p className="mt-1 text-xs text-amber-900">
              The office deadline is too close for the usual time. Agree a date
              with the client yourself.
            </p>
          )}
        </Field>
        <Field
          label="Office deadline (optional)"
          htmlFor="client-ask-office"
          hint="Not shown to the client."
        >
          <input
            id="client-ask-office"
            type="date"
            className={inputClass}
            value={form.officeDeadline}
            onChange={(e) => set({ officeDeadline: e.target.value })}
          />
        </Field>
        <Field
          label="Form to fill in (optional)"
          htmlFor="client-ask-form"
          hint={
            upload.isPending
              ? 'Uploading…'
              : form.form
                ? `Added: ${form.form.fileName}`
                : 'The client can download it. PDF, JPG or PNG, up to 10 MB.'
          }
        >
          <input
            id="client-ask-form"
            type="file"
            accept="application/pdf,image/jpeg,image/png"
            className="block w-full text-xs"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) upload.mutate(file);
            }}
          />
        </Field>
      </div>
      {upload.isError && (
        <ErrorText error={upload.error} fallback="Could not upload the form" />
      )}
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={!!form.mail}
          disabled={!context.data?.to}
          onChange={(e) =>
            set({
              mail: e.target.checked
                ? {
                    subject: '',
                    body: mailStart(
                      form,
                      context.data?.signature ?? '',
                      formatDate
                    ),
                  }
                : null,
            })
          }
        />
        <span>
          Also send an e-mail
          <span className="block text-xs text-gray-500">
            {context.data?.to
              ? 'Without it the client only sees the request in their account.'
              : 'No e-mail address for this client.'}
          </span>
        </span>
      </label>
      {form.mail && (
        <>
          <Field label="Subject" htmlFor="client-ask-subject">
            <input
              id="client-ask-subject"
              required
              maxLength={200}
              className={inputClass}
              value={form.mail.subject}
              onChange={(e) =>
                set({ mail: { ...form.mail!, subject: e.target.value } })
              }
            />
          </Field>
          <Field
            label="E-mail"
            htmlFor="client-ask-body"
            hint={`Goes to ${context.data?.to} exactly as written here.`}
          >
            <textarea
              id="client-ask-body"
              rows={8}
              required
              maxLength={10000}
              className={inputClass}
              value={form.mail.body}
              onChange={(e) =>
                set({ mail: { ...form.mail!, body: e.target.value } })
              }
            />
          </Field>
          {next && (
            <PromisedDate
              id="client-ask-promised"
              subject={form.mail.subject}
              body={form.mail.body}
              form={promise}
              next={next}
              onChange={(changed, body) =>
                set({ mail: { ...form.mail!, body, promise: changed } })
              }
            />
          )}
        </>
      )}
      <FormButtons
        label={
          form.mail ? 'Save and send e-mail' : 'Put in the client’s account'
        }
        pending={save.isPending}
        disabled={!input || upload.isPending}
        onClose={onClose}
      />
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save the request" />
      )}
    </form>
  );
}
