'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  deleteApproved,
  getDeletion,
  getLiveDeletion,
  retryFiles,
  setLiveDeletion,
  type DeletionView,
} from '@/lib/privacy-deletion-api';
import {
  DELETE_PHRASE,
  TURN_ON_PHRASE,
  deletionBlock,
  deletionSummary,
  logText,
} from '@/lib/privacy-deletion-rules';
import { PRIVACY_KEY, type BatchView } from '@/lib/privacy-api';
import { nameOf, useRefreshPrivacy } from '@/components/PrivacyRequestsCard';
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

export const useLiveDeletion = () =>
  useQuery({
    queryKey: [...PRIVACY_KEY, 'live-deletion'],
    queryFn: getLiveDeletion,
  });

/** The one switch. Off: no approved run and no test data can be deleted. */
export function LiveDeletionSwitch() {
  const refresh = useRefreshPrivacy();
  const live = useLiveDeletion();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const save = useMutation({
    mutationFn: (on: boolean) =>
      setLiveDeletion({ on, reason: reason.trim(), confirm: typed.trim() }),
    onSuccess: () => {
      setOpen(false);
      setReason('');
      setTyped('');
      refresh();
    },
  });
  if (!live.data)
    return live.isError ? (
      <ErrorText
        error={live.error}
        fallback="Could not load whether deletion is on"
      />
    ) : (
      <Spinner />
    );
  const { on, changed } = live.data;
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-gray-900">Live deletion</h2>
          <StatusDot tone={on ? 'bad' : 'neutral'} wrap>
            {on
              ? 'On: a manager can delete approved items for good'
              : 'Off: nothing can be deleted'}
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
          <Field label="Why, and who agreed" htmlFor="live-deletion-reason">
            <input
              id="live-deletion-reason"
              required
              maxLength={1000}
              className={inputClass}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          {!on && (
            <Field
              label={`Type ${TURN_ON_PHRASE}`}
              htmlFor="live-deletion-confirm"
              hint="Deleted records and files cannot be brought back."
            >
              <input
                id="live-deletion-confirm"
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
              (!on && typed.trim() !== TURN_ON_PHRASE)
            }
          >
            {on ? 'Turn live deletion off' : 'Turn live deletion on'}
          </Button>
          {save.isError && (
            <ErrorText error={save.error} fallback="Could not save" />
          )}
        </form>
      )}
    </section>
  );
}

/** An approved run: delete its items, and what became of each. */
export function BatchDeletion({ batch }: { batch: BatchView }) {
  const refresh = useRefreshPrivacy();
  const live = useLiveDeletion();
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
    mutationFn: () => retryFiles(typed.trim()),
    onSettled: done,
  });
  const d = progress ?? deletion.data;
  if (!d || !live.data)
    return deletion.isError || live.isError ? (
      <ErrorText
        error={deletion.error ?? live.error}
        fallback="Could not load the deletion"
      />
    ) : (
      <Spinner />
    );
  const block = deletionBlock(live.data.on, d);
  const busy = run.isPending || files.isPending;
  const canType = live.data.on && (!block || d.filesWaiting > 0);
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
                <Td nowrap={false}>{logText(l)}</Td>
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
