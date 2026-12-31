'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  editMessage,
  sendMessage,
  settleMessage,
  writeMessage,
  type Rejection,
  type RejectionMessage,
} from '@/lib/rejections-api';
import { sendBlocked } from '@/lib/rejection-rules';
import {
  Button,
  ErrorText,
  Field,
  formatDate,
  inputClass,
} from '@/components/ui';

const TEXTS = [
  ['subject', 'Subject of the e-mail', 0],
  ['body', 'E-mail', 14],
  ['accountHeading', 'Heading in the account', 0],
  ['accountBody', 'Text in the account', 9],
] as const;
type TextKey = (typeof TEXTS)[number][0];

/**
 * The explanation for the client: written from the record, read and changed
 * by a case manager, then sent. The e-mail, the text in the account and the
 * file of the pension office come out together.
 */
export function RejectionMessageEditor({
  rejection: r,
  message,
  allowed,
  problems,
  onProblems,
  onChanged,
}: {
  rejection: Rejection;
  message: NonNullable<Rejection['message']>;
  allowed: boolean;
  /** What to correct, or what went wrong after the sending. */
  problems: string[];
  onProblems: (problems: string[]) => void;
  onChanged: () => void;
}) {
  const { draft, sent, to, promise, openRequests } = message;
  const [promisedDate, setPromisedDate] = useState(draft?.promisedDate ?? '');
  const [texts, setTexts] = useState<Partial<Record<TextKey, string>>>({});
  const [confirming, setConfirming] = useState(false);
  // The tick holds for this text and these requests only.
  const toConfirm = [
    draft?.id,
    draft?.version,
    ...openRequests.map((q) => q.key),
  ].join();
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const requestsNamed = !openRequests.length || confirmed === toConfirm;

  const write = useMutation({
    mutationFn: () => writeMessage(r.id, promisedDate || null),
    onSuccess: onChanged,
  });
  const save = useMutation({
    mutationFn: (m: RejectionMessage) =>
      editMessage(r.id, {
        version: m.version,
        subject: texts.subject ?? m.subject,
        body: texts.body ?? m.body,
        accountHeading: texts.accountHeading ?? m.accountHeading,
        accountBody: texts.accountBody ?? m.accountBody,
        promisedDate: promisedDate || null,
      }),
    onSuccess: onChanged,
  });
  const finish = (result: { problems: string[] }) => {
    onProblems(result.problems);
    setConfirming(false);
    onChanged();
  };
  const send = useMutation({
    mutationFn: (m: RejectionMessage) =>
      sendMessage(r.id, {
        version: m.version,
        expectedTo: to,
        namedRequests: requestsNamed ? openRequests.map((q) => q.key) : [],
      }),
    onSuccess: finish,
  });
  const settle = useMutation({
    mutationFn: (delivered: boolean) => settleMessage(r.id, delivered),
    onSuccess: finish,
  });
  const all = [write, save, send, settle];
  const failed = all.find((m) => m.isError);
  const busy = all.some((m) => m.isPending);
  const unsaved =
    !!draft &&
    (TEXTS.some(([key]) => (texts[key] ?? draft[key]) !== draft[key]) ||
      promisedDate !== (draft.promisedDate ?? ''));
  const blocked = draft && sendBlocked(draft, unsaved);
  const editable = allowed && draft?.status !== 'sending';

  return (
    <div className="space-y-3 border-t border-gray-100 pt-3">
      <h4 className="text-sm font-medium text-gray-900">
        Message to the client
      </h4>
      {sent.map((m) => (
        <details key={m.id} className="text-sm">
          <summary className="cursor-pointer text-gray-700">
            Sent {m.sentAt ? formatDate(m.sentAt, true) : ''} to {m.sentTo}:{' '}
            {m.subject}
          </summary>
          <p className="mt-2 text-xs text-gray-500">
            {m.status === 'withdrawn'
              ? 'Taken back: the account marks it as sent in error'
              : `In the account: “${m.clientStatus}”`}
            {m.promisedDate
              ? ` · news promised by ${formatDate(m.promisedDate)}`
              : ''}
          </p>
          <pre className="mt-1 whitespace-pre-wrap break-words rounded bg-gray-50 p-3 font-sans text-sm">
            {m.body}
          </pre>
        </details>
      ))}
      {!draft && !sent.length && (
        <p className="text-sm text-gray-600">
          The client does not know about the rejection yet.
        </p>
      )}
      {problems.length > 0 && (
        <ul
          role="alert"
          className="list-disc rounded-md bg-amber-50 py-2 pl-7 pr-3 text-sm text-amber-900"
        >
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {draft?.status === 'sending' && (
        <div className="space-y-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p>
            {draft.interrupted
              ? 'The sending broke off. Find out whether the client got the e-mail.'
              : 'The message is being sent. Reload the page in two minutes if this stays.'}
          </p>
          {draft.interrupted && allowed && (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={busy}
                onClick={() => settle.mutate(true)}
              >
                It went out: show it in the account
              </Button>
              <Button
                size="sm"
                disabled={busy}
                onClick={() => settle.mutate(false)}
              >
                It did not go out: back to the draft
              </Button>
            </div>
          )}
        </div>
      )}
      {editable && (promise || draft?.promisedDate) && (
        <Field
          label="The client hears from us again by"
          htmlFor={`promised-${r.id}`}
          hint="The e-mail has to name this day."
        >
          <input
            id={`promised-${r.id}`}
            type="date"
            value={promisedDate}
            onChange={(e) => setPromisedDate(e.target.value)}
            className={inputClass}
          />
        </Field>
      )}
      {draft?.status === 'draft' && (
        <>
          <p className="text-xs text-gray-500">
            {draft.label} · the account will show “{draft.clientStatus}”
          </p>
          {draft.lastError && (
            <p className="text-sm text-red-700">{draft.lastError}</p>
          )}
          {TEXTS.map(([key, label, rows]) => {
            const props = {
              id: `${key}-${r.id}`,
              value: texts[key] ?? draft[key],
              disabled: !allowed,
              className: inputClass,
              onChange: (
                e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
              ) => setTexts((now) => ({ ...now, [key]: e.target.value })),
            };
            return (
              <Field key={key} label={label} htmlFor={props.id}>
                {rows ? (
                  <textarea rows={rows} {...props} />
                ) : (
                  <input {...props} />
                )}
              </Field>
            );
          })}
        </>
      )}
      {editable && (
        <div className="flex flex-wrap items-center gap-2">
          {draft && (
            <Button
              size="sm"
              disabled={busy || (!unsaved && !draft.outdated)}
              onClick={() => save.mutate(draft)}
            >
              Save draft
            </Button>
          )}
          <Button
            size="sm"
            variant={draft ? 'ghost' : 'secondary'}
            disabled={busy}
            onClick={() => write.mutate()}
          >
            {draft
              ? 'Write again from the record'
              : sent.length
                ? 'Write another message'
                : 'Write the message'}
          </Button>
          {draft && !confirming && (
            <Button
              size="sm"
              variant="primary"
              disabled={busy || !!blocked}
              onClick={() => setConfirming(true)}
            >
              Send to the client
            </Button>
          )}
          {blocked && <span className="text-xs text-gray-500">{blocked}</span>}
        </div>
      )}
      {editable && draft && confirming && !blocked && (
        <div className="space-y-2 rounded-md bg-gray-50 p-3 text-sm">
          <p>
            Goes to {to ?? 'nobody: the client has no address'}. The account
            then shows the text, the pension office’s file and “
            {draft.clientStatus}”.
            {draft.closesClaim ? ' The claim is closed.' : ''}
          </p>
          {openRequests.length > 0 && (
            <div className="space-y-2 rounded-md bg-amber-50 px-3 py-2 text-amber-900">
              <p>We are still waiting for this from the client:</p>
              <ul className="list-disc pl-5">
                {openRequests.map((q) => (
                  <li key={q.key} className="whitespace-pre-wrap break-words">
                    {q.text}
                    {q.dueDate ? ` (by ${formatDate(q.dueDate)})` : ''}
                  </li>
                ))}
              </ul>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={requestsNamed}
                  onChange={(e) =>
                    setConfirmed(e.target.checked ? toConfirm : null)
                  }
                  className="mt-0.5"
                />
                The text names what the client still has to do
              </label>
            </div>
          )}
          <div className="flex gap-2">
            <Button
              size="sm"
              variant={draft.closesClaim ? 'danger' : 'primary'}
              disabled={busy || !to || !requestsNamed}
              onClick={() => send.mutate(draft)}
            >
              {send.isPending
                ? 'Sending…'
                : draft.closesClaim
                  ? 'Send and close the claim'
                  : 'Send now'}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setConfirming(false)}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      {failed && <ErrorText error={failed.error} fallback="Could not save" />}
    </div>
  );
}
