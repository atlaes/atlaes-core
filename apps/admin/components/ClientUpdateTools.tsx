'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  discardDraft,
  getClientUpdateTask,
  updateTaskDraft,
  type ClientUpdateTask,
  type ClientUpdateTemplateInfo,
} from '@/lib/client-emails-api';
import { switchNeedsConfirm, templateChoices, templateHint } from '@/lib/client-update-rules';
import { Button, ErrorText, Field, Spinner, formatDate, inputClass } from '@/components/ui';

/** Another text for this update, among those the case supports. */
export function TemplateSwitch({
  task,
  templates,
  applicable,
  heldReason,
  unsaved,
  onChanged,
}: {
  task: ClientUpdateTask;
  templates: ClientUpdateTemplateInfo[];
  applicable: string[];
  heldReason?: string | null;
  unsaved: boolean;
  onChanged: () => void;
}) {
  const [asked, setAsked] = useState<string | null>(null);
  const change = useMutation({
    mutationFn: (templateKey: string) => updateTaskDraft(task.id, { templateKey, replaceEdits: switchNeedsConfirm(task, unsaved), seenVersion: task.version }),
    onSuccess: () => { setAsked(null); onChanged(); },
  });
  const choices = templateChoices(templates, applicable, task.templateKey);
  const title = (key: string | null) => templates.find((t) => t.key === key)?.title ?? key;
  const pick = (key: string) => {
    if (key === task.templateKey) return setAsked(null);
    if (switchNeedsConfirm(task, unsaved)) return setAsked(key);
    change.mutate(key);
  };
  return (
    <div className="space-y-2">
      <Field label="Template" htmlFor={`task-template-${task.id}`} hint={templateHint(heldReason)}>
        <select id={`task-template-${task.id}`} value={asked ?? task.templateKey ?? ''} disabled={change.isPending || choices.length < 2} onChange={(e) => pick(e.target.value)} className={`${inputClass} max-w-md`}>
          {choices.map((t) => (
            <option key={t.key} value={t.key}>{t.key} · {t.title}</option>
          ))}
        </select>
      </Field>
      {asked && (
        <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p>This draft was edited. Changing to &ldquo;{title(asked)}&rdquo; replaces the text. The promised date stays.</p>
          <div className="flex gap-2">
            <Button size="sm" disabled={change.isPending} onClick={() => change.mutate(asked)}>Replace the text</Button>
            <Button size="sm" variant="ghost" onClick={() => setAsked(null)}>Keep my text</Button>
          </div>
        </div>
      )}
      {change.isError && <ErrorText error={change.error} fallback="Could not change the template" />}
    </div>
  );
}

/** A draft nobody will send, or a review a decision has overtaken. */
export function DiscardDraft({ task, label = 'Discard draft', onChanged }: { task: ClientUpdateTask; label?: string; onChanged: () => void }) {
  const [reason, setReason] = useState<string | null>(null);
  const discard = useMutation({ mutationFn: () => discardDraft(task.id, (reason ?? '').trim()), onSuccess: onChanged });
  if (reason === null)
    return <Button size="sm" variant="ghost" onClick={() => setReason('')}>{label}</Button>;
  return (
    <div className="flex w-full flex-wrap items-center gap-2">
      <input aria-label="Why is it not needed?" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is it not needed?" maxLength={500} className={`${inputClass} max-w-xs`} autoFocus />
      <Button size="sm" disabled={reason.trim().length < 3 || discard.isPending} onClick={() => discard.mutate()}>Discard</Button>
      <Button size="sm" variant="ghost" onClick={() => setReason(null)}>Cancel</Button>
      {task.trigger === 'scheduled' && (
        <p className="w-full text-xs text-gray-600">No new draft is written for this period. The date promised to the client stays open here; once it has passed, the client&apos;s account no longer shows it.</p>
      )}
      {discard.isError && <ErrorText error={discard.error} fallback="Could not discard the draft" />}
    </div>
  );
}

/** Timeline: opens the e-mail exactly as it was sent. */
export function SentUpdateLink({ taskId }: { taskId: string }) {
  const [open, setOpen] = useState(false);
  const task = useQuery({ queryKey: ['client-update-sent', taskId], queryFn: () => getClientUpdateTask(taskId), enabled: open });
  return (
    <div>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="text-sm text-indigo-700 hover:underline">
        {open ? 'Hide the e-mail' : 'Show the e-mail as sent'}
      </button>
      {open && (task.isLoading ? <Spinner /> : task.isError || !task.data ? <ErrorText error={task.error} fallback="Could not load the e-mail" /> : (
        <div className="mt-2 rounded-md border border-gray-200 bg-white p-3 text-sm">
          <p className="font-medium text-gray-900">{task.data.sentSubject}</p>
          <p className="mt-2 whitespace-pre-line text-gray-600">{task.data.sentBody}</p>
          {task.data.promisedUpdateDate && <p className="mt-2 text-xs text-gray-500">Next update by {formatDate(task.data.promisedUpdateDate)}</p>}
        </div>
      ))}
    </div>
  );
}
