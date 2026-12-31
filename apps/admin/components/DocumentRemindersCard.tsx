'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  changeDocumentReminder,
  getDocumentReminders,
  type ReminderChange,
} from '@/lib/document-reminders-api';
import {
  DOWNLOAD_TEXT,
  documentSequences,
  followedUpBody,
  nextText,
  sentText,
  showReminders,
  type ReminderItem,
  type RemindersView,
} from '@/lib/document-reminder-rules';
import {
  Button,
  ErrorText,
  Field,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

const berlinToday = () =>
  new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });
const day = (iso: string) => formatDate(iso);

/**
 * Claim page (GPR): what the client still owes, the reminders sent and what
 * comes next; pause, settle a call for help, record a follow-up. Renders
 * nothing while nothing is owed and nothing was sent.
 */
export function DocumentRemindersCard({
  claimId,
  wrap,
  onChanged,
}: {
  claimId: string;
  wrap: (body: React.ReactNode) => React.ReactNode;
  onChanged: () => void;
}) {
  const queryClient = useQueryClient();
  const key = ['admin-claim', claimId, 'document-reminders'];
  const query = useQuery({
    queryKey: key,
    queryFn: () => getDocumentReminders(claimId),
  });
  if (query.isError)
    return wrap(
      <ErrorText error={query.error} fallback="Could not load the reminders" />
    );
  const view = query.data;
  if (!view || !showReminders(view)) return null;
  return wrap(
    <div className="space-y-4 text-sm text-gray-700">
      {view.status.map((s) => (
        <StatusDot key={s} tone="wait">
          {s}
        </StatusDot>
      ))}
      <p>
        {view.orderedAt ? `Ordered ${day(view.orderedAt)}` : 'No order'}
        {view.lastActivityAt
          ? ` · client last active ${day(view.lastActivityAt)}`
          : ''}
      </p>
      {view.formDownload && <p>{DOWNLOAD_TEXT[view.formDownload]}</p>}
      {documentSequences(view).map((s) => (
        <div key={s.kind} className="space-y-2">
          <p className="font-medium text-gray-900">{s.label}</p>
          <p>{sentText(s.messages, day)}</p>
          {s.items.map((item) => (
            <ReminderPanel
              key={item.subjectKey}
              claimId={claimId}
              item={item}
              view={view}
              startsOn={s.startsOn}
              onSaved={(next) => {
                queryClient.setQueryData(key, next);
                onChanged();
              }}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

/** One thing owed: what comes next, pause, help given, followed up. */
export function ReminderPanel({
  claimId,
  item,
  view,
  startsOn,
  onSaved,
}: {
  claimId: string;
  item: ReminderItem;
  view: RemindersView;
  startsOn: string | null;
  onSaved: (view: RemindersView) => void;
}) {
  const id = `${item.kind}-${item.subjectKey}`.replace(/[^\w-]/g, '-');
  const [until, setUntil] = useState('');
  const [note, setNote] = useState('');
  const [againOn, setAgainOn] = useState('');
  const change = useMutation({
    mutationFn: (body: ReminderChange) =>
      changeDocumentReminder(claimId, item, body),
    onSuccess: (next) => {
      setUntil('');
      setNote('');
      setAgainOn('');
      onSaved(next);
    },
  });
  const today = berlinToday();
  const followedUp = followedUpBody(note, againOn, today);
  return (
    <div className="space-y-2 rounded-md border border-gray-200 p-3">
      <p className="font-medium text-gray-900">{item.label}</p>
      <p>
        Asked for {day(item.dayZero)}, {item.ageDays}{' '}
        {item.ageDays === 1 ? 'day' : 'days'} ago
      </p>
      <p>{nextText(item, view, startsOn, day)}</p>
      {item.expectedDate && (
        <p>The client expects to have it by {day(item.expectedDate)}</p>
      )}
      {item.followUp?.note && <p>Last follow-up: {item.followUp.note}</p>}
      {item.helpAskedAt && (
        <div className="space-y-2">
          <p>Asked for help {formatDate(item.helpAskedAt, true)}</p>
          {item.helpMessage && (
            <p className="whitespace-pre-wrap break-words">
              {item.helpMessage}
            </p>
          )}
          <Button
            size="sm"
            variant="secondary"
            disabled={change.isPending}
            onClick={() => change.mutate({ action: 'help_done' })}
          >
            Help given
          </Button>
        </div>
      )}
      {item.followUp && !item.followUp.doneAt && (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (followedUp)
              change.mutate({ action: 'followed_up', ...followedUp });
          }}
        >
          <Field label="What did you do?" htmlFor={`${id}-note`}>
            <textarea
              id={`${id}-note`}
              rows={2}
              maxLength={1000}
              className={inputClass}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <Field
            label="If still missing, open the task again on"
            htmlFor={`${id}-again`}
          >
            <input
              id={`${id}-again`}
              type="date"
              className={inputClass}
              value={againOn}
              onChange={(e) => setAgainOn(e.target.value)}
            />
          </Field>
          <Button
            type="submit"
            size="sm"
            disabled={!followedUp || change.isPending}
          >
            Followed up
          </Button>
        </form>
      )}
      {item.pausedUntil ? (
        <div className="flex flex-wrap items-center gap-2">
          <span>Paused until {day(item.pausedUntil)}</span>
          <Button
            size="sm"
            variant="secondary"
            disabled={change.isPending}
            onClick={() => change.mutate({ action: 'pause', until: null })}
          >
            End the pause
          </Button>
        </div>
      ) : (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (until > today) change.mutate({ action: 'pause', until });
          }}
        >
          <Field
            label="Pause until"
            htmlFor={`${id}-pause`}
            hint="No e-mail and no task for this document before this day."
          >
            <input
              id={`${id}-pause`}
              type="date"
              className={inputClass}
              value={until}
              onChange={(e) => setUntil(e.target.value)}
            />
          </Field>
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            disabled={!(until > today) || change.isPending}
          >
            Pause
          </Button>
        </form>
      )}
      {change.isError && (
        <ErrorText error={change.error} fallback="Could not save" />
      )}
    </div>
  );
}
