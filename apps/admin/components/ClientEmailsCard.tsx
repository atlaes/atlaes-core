'use client';

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Mail, Send } from 'lucide-react';
import {
  confirmDraftDates,
  draftPlaceholders,
  getClientUpdateCase,
  getMessageContext,
  hasClientDeadline,
  isOldDeadlineDraft,
  postingDateChange,
  sendInterrupted,
  settlePromise,
  sendClientMessage,
  sendTask,
  updateTaskDraft,
  type ClientMessageContext,
  type ClientUpdateCase,
  type ClientUpdateTask,
  type ClientUpdateTemplateInfo,
  type SendOutcome,
} from '@/lib/client-emails-api';
import { stopText } from '@/lib/update-stops';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';
import { sentNote, type MessageOutcome } from '@/lib/client-message-rules';
import { DiscardDraft, TemplateSwitch } from '@/components/ClientUpdateTools';
import { RejectionDraftRows, useRejectionDrafts } from '@/components/RejectionDraftRows';
import { ContactTakeover } from '@/components/ContactTakeover';
import { LatestCallNote, PromisedDate } from '@/components/DraftAids';
import { emptyPromise, promiseAfterLoad, promiseView, updateHold } from '@/lib/promise-rules';
import { todayBerlin } from '@/components/PrivacyRequestsCard';
import { NextStepFields } from '@/components/NextStepFields';
import { DraftReviewer, SeniorReviewForm } from '@/components/SeniorReviewForm';
import { FollowUpOverride, NewsBox } from '@/components/SendAnswers';
import { keepTyped, needsEvidenceCheck, newsAnswer, newsTick, outdatedKey, outdatedNote, setAsideBecause, type NewsTick } from '@/lib/client-update-rules';

function Problems({ outcome }: { outcome: SendOutcome | undefined }) {
  if (!outcome || outcome.sent || outcome.repeated) return null;
  return (
    <div className="mt-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
      <p className="font-medium">Not sent:</p>
      <ul className="list-disc pl-5">
        {outcome.problems.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
    </div>
  );
}

function PlaceholderHint({ text, curlyOnly = false }: { text: string; curlyOnly?: boolean }) {
  const left = draftPlaceholders(text).filter((p) => !curlyOnly || p.startsWith('{{'));
  if (!left.length) return null;
  return (
    <p className="text-xs text-amber-800">
      Replace before sending: {left.join(', ')}
    </p>
  );
}

/** Free-text e-mail ops write themselves. */
function Composer({
  claimId,
  firstName,
  context,
  onClose,
  onSent,
}: {
  claimId: string;
  firstName: string | null;
  context: ClientMessageContext;
  onClose: () => void;
  onSent: (outcome: MessageOutcome) => void;
}) {
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState(
    `${firstName ? `Dear ${firstName},` : 'Hello,'}\n\n\n\nKind regards,\n${context.signature}`
  );
  const next = context.nextUpdate;
  const [promise, setPromise] = useState(emptyPromise);
  const [news, setNews] = useState<NewsTick | null>(null);
  const send = useMutation({
    mutationFn: () =>
      sendClientMessage(claimId, {
        subject,
        body,
        ...(next ? promiseView(promise, { subject, body }, next, todayBerlin()).answer : {}),
        tellsNews: newsAnswer(news, body),
      }),
    onSuccess: (outcome) => {
      if (!outcome.sent && !outcome.repeated && outcome.question) setNews(newsTick(outcome.question, body));
      if (outcome.sent || outcome.repeated) onSent({ ...outcome, to: outcome.to ?? context.to ?? undefined });
    },
  });
  // Free text may contain [brackets]; only {{tokens}} are refused.
  const ready = !!context.to && !!subject.trim() && !!body.trim() && !draftPlaceholders(`${subject}\n${body}`).some((p) => p.startsWith('{{'));

  return (
    <div className="space-y-3 rounded-md border border-gray-200 bg-white p-3">
      <dl className="grid gap-1 text-xs text-gray-600 sm:grid-cols-[90px_minmax(0,1fr)]">
        <dt className="text-gray-500">To</dt>
        <dd className="text-gray-900">{context.to ?? 'no e-mail address on the account'}</dd>
        <dt className="text-gray-500">From</dt>
        <dd>{context.fromName}</dd>
        <dt className="text-gray-500">Replies go to</dt>
        <dd>{context.replyTo}</dd>
      </dl>
      <Field label="Subject" htmlFor="client-message-subject">
        <input
          id="client-message-subject"
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          maxLength={200}
          className={inputClass}
          autoFocus
        />
      </Field>
      <Field
        label="Message"
        htmlFor="client-message-body"
        hint="Sent as written. Leave an empty line between paragraphs."
      >
        <textarea
          id="client-message-body"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={10}
          maxLength={10000}
          className={inputClass}
        />
      </Field>
      <PlaceholderHint text={`${subject}\n${body}`} curlyOnly />
      {next && (
        <PromisedDate
          id="client-message-promised"
          subject={subject}
          body={body}
          form={promise}
          next={next}
          onChange={(form, text) => { setPromise(form); setBody(text); }}
        />
      )}
      <NewsBox tick={news} text={body} onChange={setNews} />
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" size="sm" disabled={!ready || send.isPending} onClick={() => send.mutate()}>
          <Send className="h-3.5 w-3.5" />
          {send.isPending ? 'Sending…' : `Send to ${context.to ?? 'client'}`}
        </Button>
        <Button variant="ghost" size="sm" onClick={onClose}>
          Cancel
        </Button>
      </div>
      <Problems outcome={send.data} />
      {send.isError && <ErrorText error={send.error} fallback="Could not send the e-mail" />}
    </div>
  );
}

/** What stood in a draft before the platform wrote it again. */
function EarlierTexts({ task }: { task: ClientUpdateTask }) {
  if (!task.history?.length) return null;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-gray-700">Written again by the platform: earlier text ({task.history.length})</summary>
      <ul className="mt-2 space-y-3">
        {task.history.map((h) => (
          <li key={h.at} className="text-gray-600">
            <p className="text-xs text-gray-500">{formatDate(h.at, true)} · {h.because}</p>
            <p className="mt-1 font-medium">{h.subject}</p>
            <p className="whitespace-pre-line">{h.body}</p>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** One open draft from the client-update engine. */
function DraftTask({
  task,
  template,
  data,
  to,
  next,
  onChanged,
}: {
  task: ClientUpdateTask;
  template: ClientUpdateTemplateInfo | undefined;
  data: ClientUpdateCase;
  /** The client's address as shown here; the server compares it. */
  to: string | null;
  next: { current: string | null; ended: boolean };
  onChanged: () => void;
}) {
  const [subject, setSubject] = useState(task.draftSubject ?? '');
  const [body, setBody] = useState(task.draftBody ?? '');
  const [promise, setPromise] = useState(emptyPromise);
  const incoming = { subject: task.draftSubject ?? '', body: task.draftBody ?? '' };
  // The text on screen as it came from the server, and which one it is.
  const [loaded, setLoaded] = useState({ ...incoming, version: task.version });
  // A new template or deadline replaces the text on purpose.
  const replace = useRef(false);
  const load = () => {
    replace.current = false;
    setPromise((form) => promiseAfterLoad(form, body, incoming.body));
    setSubject(incoming.subject);
    setBody(incoming.body);
    setLoaded({ ...incoming, version: task.version });
  };
  const newer = keepTyped(loaded, { subject, body }, incoming);
  useEffect(() => {
    if (replace.current || !newer) load();
    // Only when another text arrives, not while staff type.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.version]);
  const dirty = subject !== incoming.subject || body !== incoming.body;
  const typed = { draftSubject: subject, draftBody: body, seenVersion: loaded.version };

  const save = useMutation({
    mutationFn: () => updateTaskDraft(task.id, typed),
    onSuccess: onChanged,
  });
  const putStep = useMutation({
    mutationFn: (nextStep: { what: string; date: string }) => updateTaskDraft(task.id, { ...(dirty ? typed : { seenVersion: loaded.version }), nextStep }),
    onSuccess: () => { replace.current = true; onChanged(); },
  });
  const old = isOldDeadlineDraft(task);
  const [deadline, setDeadline] = useState('');
  const putDeadline = useMutation({
    mutationFn: () => updateTaskDraft(task.id, { customerActionDue: deadline, seenVersion: loaded.version }),
    onSuccess: () => { replace.current = true; onChanged(); },
  });
  const [news, setNews] = useState<NewsTick | null>(null);
  const send = useMutation({
    mutationFn: async (followUpOverride?: { key: string; reason: string }) => {
      const saved = dirty ? await updateTaskDraft(task.id, typed) : null;
      return sendTask(task.id, { seenVersion: saved?.version ?? loaded.version, ...promiseView(promise, { subject, body }, next, todayBerlin()).answer, expectedTo: to, tellsNews: newsAnswer(news, body), followUpOverride });
    },
    // Also when it was refused: the server may have written the draft again.
    onSuccess: (outcome) => {
      if (!outcome.sent && !outcome.repeated && outcome.question) setNews(newsTick(outcome.question, body));
      onChanged();
    },
  });
  const checked = useMutation({
    mutationFn: () => updateTaskDraft(task.id, { ...(dirty ? typed : { seenVersion: loaded.version }), evidenceChecked: true, seenOutdated: outdatedKey(task), seenContact: data.newestContact ?? null }),
    onSuccess: () => { send.reset(); onChanged(); },
  });
  const outdated = outdatedNote(task);
  const datesChanged = postingDateChange(task);
  const confirm = useMutation({
    mutationFn: async () => {
      if (dirty) await updateTaskDraft(task.id, typed);
      await confirmDraftDates(task.id);
    },
    onSuccess: onChanged,
  });

  return (
    <li className="space-y-3 rounded-md border border-gray-200 bg-white p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-medium text-gray-900">
          {task.templateKey ? `${task.templateKey} · ` : ''}
          {template?.title ?? 'Client update'}
        </p>
        <p className="text-xs text-gray-500">
          due {formatDate(task.dueDate)} · drafted for {task.assignedTo}
        </p>
      </div>
      {template?.note && <p className="text-xs text-gray-500">{template.note}</p>}
      {sendInterrupted(task) && (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Sending was interrupted; the e-mail may already have gone out. Check the client&apos;s e-mail log before sending again.
        </p>
      )}
      {datesChanged && (
        <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p>Posting date changed from {datesChanged}. This draft was edited, so its text was kept: check the dates before sending.</p>
          <Button size="sm" disabled={confirm.isPending} onClick={() => confirm.mutate()}>
            {confirm.isPending ? 'Saving…' : 'Dates are checked'}
          </Button>
          {confirm.isError && <ErrorText error={confirm.error} fallback="Could not save" />}
        </div>
      )}
      {outdated && (
        <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p>This draft is outdated. {outdated} It was changed by hand, so its text was kept: correct it, choose another template or discard it.</p>
          <Button size="sm" disabled={checked.isPending || newer} onClick={() => checked.mutate()}>
            {checked.isPending ? 'Saving…' : 'I have checked the text, it is right'}
          </Button>
        </div>
      )}
      {newer && (
        <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p>Something new is on file and this draft was written again. Below is still what you typed.</p>
          <Button size="sm" onClick={load}>Show the new text</Button>
        </div>
      )}
      <EarlierTexts task={task} />
      <TemplateSwitch task={task} templates={data.templates} applicable={data.applicableTemplates} heldReason={data.templatesHeldReason} unsaved={dirty} onChanged={() => { replace.current = true; onChanged(); }} />
      {(task.templateKey === 'M5' || task.templateKey === 'M6B') && (
        <DraftReviewer task={task} reviewerName={data.case.reviewerName} reviewerRole={data.case.reviewerRole} disabled={dirty} onChanged={onChanged} />
      )}
      {to && <p className="text-xs text-gray-600">Goes to {to}</p>}
      <Field label="Subject" htmlFor={`task-subject-${task.id}`}>
        <input id={`task-subject-${task.id}`} value={subject} onChange={(e) => setSubject(e.target.value)} className={inputClass} />
      </Field>
      <Field label="E-mail" htmlFor={`task-body-${task.id}`}>
        <textarea id={`task-body-${task.id}`} value={body} onChange={(e) => setBody(e.target.value)} rows={12} className={inputClass} />
      </Field>
      <PlaceholderHint text={`${subject}\n${body}`} />
      {hasClientDeadline(task) && (
        <div className="space-y-2">
          {old && (
            <p className="text-xs text-amber-800">
              This draft may show the date of the letter instead of the client’s deadline. Enter the deadline below, or save the draft again, before sending.
            </p>
          )}
          <Field
            label="Client has to answer by"
            htmlFor={`task-deadline-${task.id}`}
            hint="Also changes the date of the request, which the account and the reminders show. Writes the draft again from the template; your own changes to the text are lost. A draft that names another date in its text is not sent."
          >
            <input id={`task-deadline-${task.id}`} type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} className={`${inputClass} max-w-[200px]`} />
          </Field>
          <Button size="sm" disabled={!deadline || putDeadline.isPending} onClick={() => putDeadline.mutate()}>
            Put this date in the draft
          </Button>
          {putDeadline.isError && <ErrorText error={putDeadline.error} fallback="Could not change the date" />}
        </div>
      )}
      <NextStepFields task={task} today={todayBerlin()} pending={putStep.isPending} disabled={newer} onSave={(s) => putStep.mutate(s)} />
      {putStep.isError && <ErrorText error={putStep.error} fallback="Could not save the next step" />}
      <PromisedDate
        id={`task-promised-${task.id}`}
        subject={subject}
        body={body}
        form={promise}
        next={next}
        schedule={data.nextUpdate}
        action={data.case.nextOfficeAction}
        onChange={(form, text) => { setPromise(form); setBody(text); }}
      />
      <NewsBox tick={news} text={body} onChange={setNews} />
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" size="sm" disabled={send.isPending || !!data.case.withdrawalHeld || !!datesChanged || !!outdated || newer || !subject.trim() || !body.trim()} onClick={() => send.mutate(undefined)}>
          <Send className="h-3.5 w-3.5" />
          {send.isPending ? 'Sending…' : 'Send to client'}
        </Button>
        <Button size="sm" disabled={(!dirty && !old) || save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? 'Saving…' : 'Save draft'}
        </Button>
        <DiscardDraft task={task} onChanged={onChanged} />
      </div>
      <Problems outcome={send.data} />
      {send.data && !send.data.sent && !send.data.repeated && send.data.followUp && !outdated && !dirty && (
        <FollowUpOverride followUp={send.data.followUp} pending={send.isPending} onSend={(o) => send.mutate(o)} />
      )}
      {send.data && !send.data.sent && needsEvidenceCheck(send.data.problems) && (
        <Button size="sm" disabled={checked.isPending} onClick={() => checked.mutate()}>
          {checked.isPending ? 'Saving…' : 'I have checked the text against the new contact'}
        </Button>
      )}
      {checked.isError && <ErrorText error={checked.error} fallback="Could not save the check" />}
      {send.isError && <ErrorText error={send.error} fallback="Could not send the update" />}
      {save.isError && <ErrorText error={save.error} fallback="Could not save the draft" />}
    </li>
  );
}

/** Closed case with a date the client still waits for. */
function OpenPromise({ claimId, date, onChanged }: { claimId: string; date: string; onChanged: () => void }) {
  const [note, setNote] = useState('');
  const settle = useMutation({ mutationFn: () => settlePromise(claimId, note.trim()), onSuccess: onChanged });
  return (
    <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm">
      <p className="font-medium text-amber-900">
        The case is closed, but the client was promised news by {formatDate(date)}.
      </p>
      <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="How was the client informed? (required)" className={inputClass} />
      <Button size="sm" disabled={settle.isPending || note.trim().length < 3} onClick={() => settle.mutate()}>
        Client was informed
      </Button>
      {settle.isError && <ErrorText error={settle.error} fallback="Could not save" />}
    </div>
  );
}

/**
 * Claim page, "Client e-mails": write to the client, send the drafted
 * client updates, and see what was sent. Free-text messages also appear
 * on the timeline.
 */
export function ClientEmailsCard({
  claimId,
  firstName,
  onSent,
  wrap,
}: {
  claimId: string;
  firstName: string | null;
  /** Refresh the claim (timeline) after a message went out. */
  onSent: () => void;
  wrap: (body: React.ReactNode, action: React.ReactNode) => React.ReactNode;
}) {
  const queryClient = useQueryClient();
  const [composing, setComposing] = useState(false);
  const [lastSent, setLastSent] = useState<ReturnType<typeof sentNote> | null>(null);
  const contextQuery = useQuery({ queryKey: ['admin-client-message-context', claimId], queryFn: () => getMessageContext(claimId) });
  const rejectionDrafts = useRejectionDrafts(claimId);
  const caseKey = ['admin-client-update-case', claimId];
  const caseQuery = useQuery({ queryKey: caseKey, queryFn: () => getClientUpdateCase(claimId) });
  const refreshCase = () => {
    queryClient.invalidateQueries({ queryKey: caseKey });
    queryClient.invalidateQueries({ queryKey: ['admin-client-message-context', claimId] });
    onSent();
  };

  const action = !composing && contextQuery.data && (
    <Button size="sm" onClick={() => { setComposing(true); setLastSent(null); }}>
      <Mail className="h-3.5 w-3.5" />
      Write to client
    </Button>
  );

  if (contextQuery.isLoading || caseQuery.isLoading) return wrap(<Spinner />, null);

  const data = caseQuery.data;
  const templates = new Map((data?.templates ?? []).map((t) => [t.key, t]));
  const open = (data?.tasks ?? []).filter((t) => t.status === 'open');
  const setAside = (data?.tasks ?? []).filter((t) => setAsideBecause(t));
  const sent = (data?.tasks ?? [])
    .filter((t) => t.status === 'sent' || t.status === 'done')
    .sort((a, b) => new Date(b.sentAt ?? 0).getTime() - new Date(a.sentAt ?? 0).getTime());

  return wrap(
    <div className="space-y-4">
      {contextQuery.isError && <ErrorText error={contextQuery.error} fallback="Could not load the client's address" />}
      {composing && contextQuery.data && (
        <Composer
          claimId={claimId}
          firstName={firstName}
          context={contextQuery.data}
          onClose={() => setComposing(false)}
          onSent={(outcome) => {
            setComposing(false);
            setLastSent(sentNote(outcome));
            onSent();
          }}
        />
      )}
      {lastSent && (
        <p className={`text-sm ${lastSent.tone === 'success' ? 'text-emerald-700' : 'text-gray-700'}`} role="status">{lastSent.text}</p>
      )}

      {caseQuery.isError ? (
        <ErrorText error={caseQuery.error} fallback="Could not load the client updates" />
      ) : data ? (
        <>
          <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
            <div><dt className="inline text-gray-500">Next update due </dt><dd className="inline text-gray-900">{updateHold(data.case) ?? formatDate(data.case.nextClientUpdateDue)}</dd></div>
            <div><dt className="inline text-gray-500">Last update sent </dt><dd className="inline text-gray-900">{formatDate(data.case.lastClientUpdateSent)}</dd></div>
            <div><dt className="inline text-gray-500">Owner </dt><dd className="inline text-gray-900">{data.case.communicationOwner}</dd></div>
            {data.case.sequenceStoppedAt && (
              <div><StatusDot tone="neutral">Updates stopped {formatDate(data.case.sequenceStoppedAt)}{stopText(data.case.sequenceStopReason)}</StatusDot></div>
            )}
          </dl>
          {!!data.case.newsWaiting?.length && (
            <div className="space-y-1 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              <p className="font-medium">News from the pension office is waiting because of the withdrawal. The client has not been told.</p>
              <ul className="list-disc pl-5">
                {data.case.newsWaiting.map((n, i) => <li key={i}>{formatDate(n.date)}: {n.outcome}</li>)}
              </ul>
              <p>A draft is prepared when a manager records the withdrawal as not effective.</p>
            </div>
          )}
          <ContactTakeover claimId={claimId} onChanged={refreshCase} />
          {data.case.openPromise && (
            <OpenPromise claimId={data.case.claimId} date={data.case.openPromise} onChanged={refreshCase} />
          )}
          {data.warnings.length > 0 && (
            <ul className="space-y-1">
              {data.warnings.map((w) => (
                <li key={`${w.kind}-${w.since}-${w.detail}`}><StatusDot tone="bad">{w.detail}</StatusDot></li>
              ))}
            </ul>
          )}

          <div>
            <LatestCallNote data={data} />
            <h3 className="mb-2 mt-3 text-sm font-semibold text-gray-900">To send ({open.length + rejectionDrafts.length})</h3>
            <RejectionDraftRows drafts={rejectionDrafts} />
            {open.length + rejectionDrafts.length === 0 ? (
              <p className="text-sm text-gray-400">No drafted updates waiting.</p>
            ) : (
              <ul className="space-y-3">
                {open.map((t) =>
                  t.kind === 'senior_review' ? (
                    <SeniorReviewForm key={t.id} task={t} reviewerName={data.case.reviewerName} reviewerRole={data.case.reviewerRole} decided={!!data.case.decisionReceivedAt} onChanged={refreshCase} />
                  ) : (
                    <DraftTask key={t.id} task={t} template={t.templateKey ? templates.get(t.templateKey) : undefined} data={data} to={contextQuery.data?.to ?? null} next={contextQuery.data?.nextUpdate ?? { current: data.case.nextClientUpdateDue, ended: !!data.case.sequenceStoppedAt || !!updateHold(data.case) }} onChanged={refreshCase} />
                  )
                )}
              </ul>
            )}
          </div>

          {setAside.length > 0 && (
            <div>
              <h3 className="mb-2 text-sm font-semibold text-gray-900">Drafts set aside ({setAside.length})</h3>
              <ul className="divide-y divide-gray-100 text-sm">
                {setAside.map((t) => (
                  <li key={t.id} className="py-2">
                    <details>
                      <summary className="cursor-pointer text-gray-900">{t.draftSubject ?? 'Update'}</summary>
                      <p className="mt-2 text-xs text-gray-500">Not sent. {setAsideBecause(t)}</p>
                      <p className="mt-1 whitespace-pre-line text-gray-600">{t.draftBody}</p>
                      <EarlierTexts task={t} />
                    </details>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {sent.length > 0 && (
            <div>
              <h3 className="mb-2 text-sm font-semibold text-gray-900">Sent updates ({sent.length})</h3>
              <ul className="divide-y divide-gray-100 text-sm">
                {sent.map((t) => (
                  <li key={t.id} className="py-2">
                    <details>
                      <summary className="cursor-pointer text-gray-900">
                        {formatDate(t.sentAt, true)} · {t.kind === 'senior_review' ? `Six-month review by ${t.assignedTo}${t.variables?.reviewerRole ? `, ${t.variables.reviewerRole}` : ''}` : t.sentSubject ?? templates.get(t.templateKey ?? '')?.title ?? 'Update'}
                      </summary>
                      {t.sentBody && <p className="mt-2 whitespace-pre-line text-gray-600">{t.sentBody}</p>}
                    </details>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      ) : null}
    </div>,
    action
  );
}
