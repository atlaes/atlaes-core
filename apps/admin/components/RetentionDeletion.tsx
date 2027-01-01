'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  deleteApproved,
  getDeletion,
  getDeletionSettings,
  retryFiles,
  getNotices,
  noticeReturned,
  resolveNotice,
  setLiveDeletion,
  setNoticesStart,
  type DeletionKind,
  type DeletionNotice,
  type DeletionSettings,
  type DeletionView,
} from '@/lib/privacy-deletion-api';
import {
  DELETE_PHRASE,
  SWITCHES,
  TURN_ON_PHRASES,
  deletionBlock,
  deletionSummary,
  filesWaitingText,
  logText,
  noticeText,
} from '@/lib/privacy-deletion-rules';
import { PRIVACY_KEY, type BatchView } from '@/lib/privacy-api';
import {
  nameOf,
  todayBerlin,
  useRefreshPrivacy,
} from '@/components/PrivacyRequestsCard';
import {
  Button,
  ErrorText,
  Field,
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

export const useDeletionSettings = () =>
  useQuery({
    queryKey: [...PRIVACY_KEY, 'deletion-settings'],
    queryFn: getDeletionSettings,
  });

/** The switch of one kind, and the files of it that are left over. */
export function DeletionSwitch({ kind }: { kind: DeletionKind }) {
  const refresh = useRefreshPrivacy();
  const settings = useDeletionSettings();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const save = useMutation({
    mutationFn: (on: boolean) =>
      setLiveDeletion({
        kind,
        on,
        reason: reason.trim(),
        confirm: typed.trim(),
      }),
    onSuccess: () => {
      setOpen(false);
      setReason('');
      setTyped('');
      refresh();
    },
  });
  if (!settings.data)
    return settings.isError ? (
      <ErrorText
        error={settings.error}
        fallback="Could not load whether deletion is on"
      />
    ) : (
      <Spinner />
    );
  const { on, changed } =
    kind === 'retention' ? settings.data.live : settings.data.testData;
  const phrase = TURN_ON_PHRASES[kind];
  const words = SWITCHES[kind];
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-gray-900">{words.title}</h2>
          <StatusDot tone={on ? 'bad' : 'neutral'} wrap>
            {on ? words.on : words.off}
          </StatusDot>
          {changed && (
            <p className="text-xs text-gray-500">
              {formatDate(changed.at, true)}, {nameOf(changed.by)}:{' '}
              {changed.reason}
            </p>
          )}
        </div>
        <Button size="sm" onClick={() => setOpen(!open)}>
          {open ? 'Cancel' : on ? 'Turn off' : 'Turn on'}
        </Button>
      </div>
      {open && (
        <form
          className="space-y-3 rounded-md border border-gray-200 bg-white p-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(!on);
          }}
        >
          <Field label="Why, and who agreed" htmlFor={`${kind}-switch-reason`}>
            <input
              id={`${kind}-switch-reason`}
              required
              maxLength={1000}
              className={inputClass}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          {!on && (
            <Field
              label={`Type ${phrase}`}
              htmlFor={`${kind}-switch-confirm`}
              hint="Deleted records and files cannot be brought back."
            >
              <input
                id={`${kind}-switch-confirm`}
                required
                autoComplete="off"
                className={inputClass}
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
              />
            </Field>
          )}
          <Button
            type="submit"
            variant={on ? 'primary' : 'danger'}
            disabled={
              save.isPending ||
              !reason.trim() ||
              (!on && typed.trim() !== phrase)
            }
          >
            {on ? 'Turn deletion off' : 'Turn deletion on'}
          </Button>
          {save.isError && (
            <ErrorText error={save.error} fallback="Could not save" />
          )}
        </form>
      )}
      <WaitingFiles kind={kind} on={on} n={settings.data.filesWaiting[kind]} />
      {kind === 'retention' && (
        <NoticesStart
          key={settings.data.noticesStartOn}
          startOn={settings.data.noticesStartOn}
          lines={settings.data.noticeLines}
        />
      )}
    </section>
  );
}

/** Files whose records are gone: a manager can try them again. */
function WaitingFiles({
  kind,
  on,
  n,
}: {
  kind: DeletionKind;
  on: boolean;
  n: number;
}) {
  const refresh = useRefreshPrivacy();
  const [typed, setTyped] = useState('');
  const retry = useMutation({
    mutationFn: () => retryFiles(kind, typed.trim()),
    onSettled: () => {
      setTyped('');
      refresh();
    },
  });
  const text = filesWaitingText(n);
  if (!text) return null;
  const id = `${kind}-files-confirm`;
  return (
    <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3">
      <p className="text-sm text-amber-900" role="status">
        {text}.{!on && ' Turn the deletion on to try again.'}
      </p>
      {on && (
        <>
          <Field label={`Type ${DELETE_PHRASE} to confirm`} htmlFor={id}>
            <input
              id={id}
              autoComplete="off"
              className={`${inputClass} max-w-xs`}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
          </Field>
          <Button
            size="sm"
            disabled={typed.trim() !== DELETE_PHRASE || retry.isPending}
            onClick={() => retry.mutate()}
          >
            Try the remaining files again
          </Button>
        </>
      )}
      {retry.data && retry.data.failed > 0 && (
        <p className="text-sm text-red-700">
          {retry.data.failed} could not be deleted again. They stay on the list.
        </p>
      )}
      {retry.isError && (
        <ErrorText error={retry.error} fallback="Could not delete the files" />
      )}
    </div>
  );
}

/** One e-mail to each inactive account before it may be deleted. */
function NoticesStart({
  startOn,
  lines,
}: {
  startOn: string | null;
  lines: DeletionSettings['noticeLines'];
}) {
  const refresh = useRefreshPrivacy();
  const [day, setDay] = useState(startOn ?? '');
  const save = useMutation({
    mutationFn: setNoticesStart,
    onSuccess: refresh,
  });
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(day);
      }}
    >
      <Field
        label="Notices to inactive accounts, from"
        htmlFor="notices-start"
        hint={
          startOn
            ? 'Clients in an approved run get one e-mail. Only while live deletion is on.'
            : 'Off: no e-mail is sent, and no account can be deleted.'
        }
      >
        <input
          id="notices-start"
          type="date"
          min={todayBerlin()}
          className={`${inputClass} max-w-xs`}
          value={day}
          onChange={(e) => setDay(e.target.value)}
        />
      </Field>
      <div className="flex gap-2">
        <Button
          size="sm"
          type="submit"
          disabled={!day || day === startOn || save.isPending}
        >
          Save start date
        </Button>
        {startOn && (
          <Button
            size="sm"
            type="button"
            disabled={save.isPending}
            onClick={() => save.mutate(null)}
          >
            Turn notices off
          </Button>
        )}
      </div>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save the date" />
      )}
      <details className="text-sm">
        <summary className="cursor-pointer text-gray-700">
          Text of the notice
          {lines.some((l) => !l.approved) &&
            ' (contains drafts that are not approved)'}
        </summary>
        <ul className="mt-2 space-y-1 border-l border-gray-200 pl-3">
          {lines.map((l) => (
            <li key={l.text}>
              {l.text}
              {(l.when || !l.approved) && (
                <span className="block text-xs text-gray-600">
                  {l.when}
                  {!l.approved && (
                    <strong className="text-amber-800">
                      {l.when ? '. ' : ''}Draft, not approved
                    </strong>
                  )}
                </span>
              )}
            </li>
          ))}
        </ul>
      </details>
    </form>
  );
}

/** An approved run: delete its items, and what became of each. */
export function BatchDeletion({ batch }: { batch: BatchView }) {
  const refresh = useRefreshPrivacy();
  const settings = useDeletionSettings();
  const [typed, setTyped] = useState('');
  const [progress, setProgress] = useState<DeletionView | null>(null);
  const deletion = useQuery({
    queryKey: [...PRIVACY_KEY, 'deletion', batch.id],
    queryFn: () => getDeletion(batch.id),
  });
  const done = () => {
    setProgress(null);
    setTyped('');
    refresh();
  };
  const run = useMutation({
    mutationFn: () => deleteApproved(batch.id, typed.trim(), setProgress),
    onSettled: done,
  });
  const files = useMutation({
    mutationFn: () => retryFiles('retention', typed.trim()),
    onSettled: done,
  });
  const d = progress ?? deletion.data;
  if (!d || !settings.data)
    return deletion.isError || settings.isError ? (
      <ErrorText
        error={deletion.error ?? settings.error}
        fallback="Could not load the deletion"
      />
    ) : (
      <Spinner />
    );
  const on = settings.data.live.on;
  const block = deletionBlock(on, d);
  const busy = run.isPending || files.isPending;
  const canType = on && (!block || d.filesWaiting > 0);
  const confirmed = typed.trim() === DELETE_PHRASE;
  const label = (cls: string | null) =>
    batch.classes.find((c) => c.class === cls)?.label ?? cls;
  return (
    <section className="space-y-3 rounded-md border border-gray-200 bg-white p-3">
      <h3 className="text-sm font-semibold text-gray-900">Deletion</h3>
      <p className="text-sm text-gray-700" role="status">
        {deletionSummary(d)}
        {run.isPending ? '. Working…' : ''}
      </p>
      {block && <p className="text-sm text-gray-600">{block}</p>}
      {canType && (
        <>
          <Field
            label={`Type ${DELETE_PHRASE} to confirm`}
            htmlFor="batch-delete-confirm"
            hint="Records and files are deleted for good. Every item is checked again right before; what is protected now is skipped."
          >
            <input
              id="batch-delete-confirm"
              autoComplete="off"
              className={`${inputClass} max-w-xs`}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
          </Field>
          <div className="flex flex-wrap gap-2">
            {!block && (
              <Button
                variant="danger"
                disabled={!confirmed || busy}
                onClick={() => run.mutate()}
              >
                Delete the approved items for good
              </Button>
            )}
            {d.filesWaiting > 0 && (
              <Button
                disabled={!confirmed || busy}
                onClick={() => files.mutate()}
              >
                Try the remaining files again
              </Button>
            )}
          </div>
        </>
      )}
      {(run.isError || files.isError) && (
        <ErrorText
          error={run.error ?? files.error}
          fallback="The deletion stopped"
        />
      )}
      <Notices batchId={batch.id} />
      {d.log.length > 0 && (
        <Table>
          <TableHead>
            <Th>Records</Th>
            <Th>Result</Th>
            <Th>Detail</Th>
            <Th>When, by</Th>
          </TableHead>
          <TableBody>
            {d.log.map((l, i) => (
              <tr key={l.itemId ?? i}>
                <Td nowrap={false}>{label(l.class)}</Td>
                <Td>
                  <StatusDot
                    tone={
                      l.result === 'deleted'
                        ? 'good'
                        : l.result === 'failed'
                          ? 'bad'
                          : 'wait'
                    }
                  >
                    {l.result === 'deleted'
                      ? 'Deleted'
                      : l.result === 'failed'
                        ? 'Failed'
                        : 'Skipped'}
                  </StatusDot>
                </Td>
                <Td nowrap={false}>{logText(l, formatDate)}</Td>
                <Td>
                  {formatDate(l.at, true)}, {nameOf(l.by)}
                </Td>
              </tr>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}

function Notices({ batchId }: { batchId: string }) {
  const notices = useQuery({
    queryKey: [...PRIVACY_KEY, 'deletion-notices', batchId],
    queryFn: () => getNotices(batchId),
  });
  if (notices.isError)
    return (
      <ErrorText error={notices.error} fallback="Could not load the notices" />
    );
  if (!notices.data?.length) return null;
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-medium text-gray-900">
        Notices to inactive accounts
      </h4>
      {notices.data.map((n) => (
        <Notice key={n.id} notice={n} />
      ))}
    </div>
  );
}

function Notice({ notice: n }: { notice: DeletionNotice }) {
  const refresh = useRefreshPrivacy();
  const [note, setNote] = useState('');
  const act = useMutation({
    mutationFn: (what: 'returned' | 'informed' | 'kept') =>
      what === 'returned'
        ? noticeReturned(n.id)
        : resolveNotice(n.id, { decision: what, note: note.trim() }),
    onSuccess: refresh,
  });
  const state = noticeText(n, (d) => formatDate(d));
  return (
    <div className="space-y-2 rounded border border-gray-200 p-2 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-medium">{n.name ?? n.userId.slice(0, 8)}</span>
        <StatusDot tone={state.tone} wrap>
          {state.text}
        </StatusDot>
        {n.state === 'sent' && (
          <Button
            size="sm"
            disabled={act.isPending}
            onClick={() => act.mutate('returned')}
          >
            The e-mail came back
          </Button>
        )}
      </div>
      {n.handled && (
        <p className="text-xs text-gray-500">
          {formatDate(n.handled.at, true)}, {nameOf(n.handled.by)}:{' '}
          {n.handled.note}
        </p>
      )}
      {n.state === 'problem' && (
        <div className="space-y-2">
          <Field
            label="How the client was told, or why the account is kept"
            htmlFor={`notice-${n.id}`}
          >
            <input
              id={`notice-${n.id}`}
              maxLength={1000}
              className={inputClass}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={!note.trim() || act.isPending}
              onClick={() => act.mutate('informed')}
            >
              Client was told another way
            </Button>
            <Button
              size="sm"
              disabled={!note.trim() || act.isPending}
              onClick={() => act.mutate('kept')}
            >
              Keep the account
            </Button>
          </div>
        </div>
      )}
      {act.isError && <ErrorText error={act.error} fallback="Could not save" />}
    </div>
  );
}
