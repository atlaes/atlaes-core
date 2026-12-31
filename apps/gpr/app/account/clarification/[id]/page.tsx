'use client';

import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiErrorMessage } from '@/lib/account-api';
import {
  addProof,
  askedDraft,
  flagsLeft,
  getClarification,
  isChanged,
  needsSignature,
  prepareForm,
  recordDraft,
  removeProof,
  saveAsked,
  saveFormAnswers,
  saveRecord,
  sendAnswers,
  type AccountClarification,
  type AskedDraft,
  type Flag,
  type FormAnswer,
  type FormAnswers,
  type RecordDraft,
} from '@/lib/account-clarification';
import { AccountStateView } from '@/components/account/AccountStates';
import {
  AskedPeriodCard,
  RecordPeriodCard,
} from '@/components/account/clarification/Periods';
import { formatLongDate } from '@/components/account/format';
import {
  BackLink,
  Button,
  Card,
  Column,
  LinkButton,
  PageTitle,
} from '@/components/account/primitives';
import { RequestQuestions } from '@/components/account/RequestQuestions';
import {
  accountKeys,
  useAccountView,
} from '@/components/account/useAccountView';
// The confirmation box looks as on the payout pages.
import '@/components/account/payout/payout.css';

const TITLE = 'Your insurance record';
const FAILED = 'That did not go through. Please try again.';

interface Drafts {
  asked: Record<string, AskedDraft>;
  record: Record<string, RecordDraft>;
  form?: FormAnswers;
}
const NONE: Drafts = { asked: {}, record: {} };

/** What the pension office wants to know about the insurance record. */
export default function ClarificationPage() {
  const params = useParams();
  const requestId = typeof params.id === 'string' ? params.id : '';
  const view = useAccountView('/account/clarification/' + requestId);
  const queryClient = useQueryClient();
  const key = ['account-clarification', requestId];
  const query = useQuery({
    queryKey: key,
    queryFn: () => getClarification(requestId),
    enabled: view.state === 'ready' && !!requestId,
    retry: false,
    // What the client is typing must not jump.
    refetchOnWindowFocus: false,
  });
  const [drafts, setDrafts] = useState<Drafts>(NONE);
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const [shown, setShown] = useState<{ formId: string; url: string } | null>(
    null
  );
  const [ticked, setTicked] = useState(false);
  const [look, setLook] = useState(false);

  const show = (c: AccountClarification) => {
    queryClient.setQueryData(key, c);
    return c;
  };

  /** Everything typed and not saved, one after the other. */
  const saveAll = async (): Promise<AccountClarification> => {
    let c = queryClient.getQueryData<AccountClarification>(key)!;
    for (const p of c.periods) {
      const draft = drafts.record[p.id];
      if (isChanged(draft, recordDraft(p)) && draft.answer) {
        c = show(await saveRecord(requestId, p, draft));
        setDrafts((d) => {
          const { [p.id]: _, ...record } = d.record;
          return { ...d, record };
        });
      }
    }
    for (const p of c.intervals) {
      const draft = drafts.asked[p.id];
      if (isChanged(draft, askedDraft(p))) {
        c = show(await saveAsked(requestId, p, draft));
        setDrafts((d) => {
          const { [p.id]: _, ...asked } = d.asked;
          return { ...d, asked };
        });
      }
    }
    if (c.form && drafts.form && isChanged(drafts.form, c.form.answers)) {
      c = show(await saveFormAnswers(requestId, c.form.version, drafts.form));
      setDrafts((d) => ({ ...d, form: undefined }));
    }
    return c;
  };

  const work = useMutation({
    mutationFn: async (run: () => Promise<void>) => run(),
    // Changed by our team meanwhile: show how it is now.
    onError: () => void query.refetch(),
  });
  const busy = work.isPending;
  const later = (run: () => Promise<unknown>) => () => {
    if (!busy)
      work.mutate(async () => {
        await run();
      });
  };

  if (view.state !== 'ready') return <AccountStateView view={view} />;
  const c = query.data;
  const task = view.data.openTasks.find((t) => t.id === requestId);
  if (!c || c.state !== 'open')
    return (
      <Column width={720}>
        <BackLink href="/account">← Back to your application</BackLink>
        <PageTitle>{TITLE}</PageTitle>
        {query.isLoading ? (
          <p role="status">Loading…</p>
        ) : (
          <Card
            title={
              c?.state === 'received'
                ? 'Thank you, we have your answers.'
                : 'There is nothing to answer here'
            }
          >
            <p className="acc-card-muted">
              {c?.state === 'received'
                ? 'We are checking them and will let you know if we need anything else. Your refund application continues in the meantime.'
                : c
                  ? 'Your application overview shows anything that still needs your attention.'
                  : apiErrorMessage(
                      query.error,
                      'We could not load the questions. Please try again.'
                    )}
            </p>
            <div className="acc-actions">
              <LinkButton href="/account">Back to your application</LinkButton>
            </div>
          </Card>
        )}
      </Column>
    );

  const flags = flagsLeft(c.flags, confirmed);
  /** Beside the answer it is about; a hint, never a stop. */
  const flagsOf = (test: (f: Flag) => boolean, target: string) =>
    flags.filter(test).map((f) => (
      <div key={f.key} className="acc-task-box" role="note">
        <p>{f.message}</p>
        <div className="acc-actions">
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={() =>
              document
                .querySelector<HTMLElement>(
                  `#${target} input, #${target} select, #${target} button.acc-btn`
                )
                ?.focus()
            }
          >
            Correct my answer
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={() => setConfirmed([...confirmed, f.key])}
          >
            My answer is correct
          </Button>
        </div>
      </div>
    ));

  const send = later(async () => {
    const saved = await saveAll();
    const left = flagsLeft(saved.flags, confirmed);
    setLook(left.length > 0);
    if (left.length) return;
    // Read the completed form first; an older one is not signed.
    if (needsSignature(saved) && !(shown && ticked)) {
      setShown(await prepareForm(requestId));
      setTicked(false);
      return;
    }
    const result = await sendAnswers(requestId, {
      confirmedFlags: confirmed,
      form: shown ? { id: shown.formId, confirmed: ticked } : null,
    }).catch((error) => {
      setShown(null);
      throw error;
    });
    show(result.clarification);
    setLook(!result.sent);
    void queryClient.invalidateQueries({ queryKey: accountKeys.all });
  });
  const change = (next: Partial<Drafts>) => {
    // The form shown before says something else now.
    setShown(null);
    setTicked(false);
    setDrafts({ ...drafts, ...next });
  };
  const answers = drafts.form ?? c.form?.answers ?? {};
  const signing = !!shown && needsSignature(c);

  return (
    <Column width={720}>
      <BackLink href="/account">← Back to your application</BackLink>
      <PageTitle>{TITLE}</PageTitle>
      <form
        className="acc-form"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <div className="acc-task-box">
          {c.dueDate ? (
            <p className="acc-banner-title">
              Due by {formatLongDate(c.dueDate)}
            </p>
          ) : null}
          <p style={{ whiteSpace: 'pre-line' }}>{c.message}</p>
          {c.excerptUrl ? (
            <p>
              <a
                href={c.excerptUrl}
                target="_blank"
                rel="noreferrer"
                className="acc-link"
              >
                Open the page of your insurance record
              </a>
            </p>
          ) : null}
        </div>

        {c.periods.length ? (
          <h2 className="acc-tl-title">
            Your contributions in Germany, as recorded
          </h2>
        ) : null}
        {c.periods.map((p) => (
          <RecordPeriodCard
            key={p.id}
            period={p}
            draft={drafts.record[p.id] ?? recordDraft(p)}
            busy={busy}
            flags={flagsOf((f) => f.periodId === p.id, `period-${p.id}`)}
            onChange={(draft) =>
              change({ record: { ...drafts.record, [p.id]: draft } })
            }
          />
        ))}

        <h2 className="acc-tl-title">
          The periods the pension office asks about
        </h2>
        {c.intervals.map((p) => {
          const draft = drafts.asked[p.id];
          const file = (run: () => Promise<AccountClarification>) =>
            later(async () => {
              await saveAll();
              show(await run());
            });
          return (
            <AskedPeriodCard
              key={p.id}
              period={p}
              draft={draft ?? askedDraft(p)}
              busy={busy}
              flags={flagsOf((f) => f.intervalId === p.id, `interval-${p.id}`)}
              onChange={(next) =>
                change({ asked: { ...drafts.asked, [p.id]: next } })
              }
              onSave={isChanged(draft, askedDraft(p)) ? later(saveAll) : null}
              onUpload={(f) => {
                setShown(null);
                file(() => addProof(requestId, p.id, f))();
              }}
              onRemoveFile={(id) => file(() => removeProof(requestId, id))()}
            />
          );
        })}

        {c.form && c.form.status === 'open' ? (
          <Card title="A few more questions" as="h2" size="sm">
            {c.form.returnReason ? <p>{c.form.returnReason}</p> : null}
            {c.form.questions.map((q) => {
              const a = answers[q.key];
              return (
                <fieldset
                  key={q.key}
                  style={{ border: 0, margin: 0, padding: 0 }}
                >
                  <legend>{q.text}</legend>
                  {(
                    [
                      ['yes', 'Yes'],
                      ['no', 'No'],
                      ['unknown', "I don't know"],
                    ] as [FormAnswer, string][]
                  ).map(([value, label]) => (
                    <label key={value} className="pay-confirm">
                      <input
                        type="radio"
                        name={`question-${q.key}`}
                        checked={a?.answer === value}
                        disabled={busy}
                        onChange={() =>
                          change({
                            form: {
                              ...answers,
                              [q.key]: { ...a, answer: value },
                            },
                          })
                        }
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                  {a?.answer === 'yes' ? (
                    <input
                      aria-label={`${q.text} Details`}
                      placeholder="When and where?"
                      className="acc-input"
                      maxLength={1000}
                      disabled={busy}
                      value={a.details ?? ''}
                      onChange={(e) =>
                        change({
                          form: {
                            ...answers,
                            [q.key]: { ...a, details: e.target.value },
                          },
                        })
                      }
                    />
                  ) : null}
                </fieldset>
              );
            })}
          </Card>
        ) : null}

        {signing ? (
          <Card title="Read and authorise the German form" as="h2" size="sm">
            <p>
              We put your answers above into the German form A0111. Please check
              your answers and open the completed form.
            </p>
            <p>
              <a
                href={shown.url}
                target="_blank"
                rel="noreferrer"
                className="acc-link"
              >
                Open the completed form (German)
              </a>
            </p>
            <label className="pay-confirm">
              <input
                type="checkbox"
                checked={ticked}
                disabled={busy}
                onChange={(e) => setTicked(e.target.checked)}
              />
              <span>{c.form!.confirmationText}</span>
            </label>
          </Card>
        ) : null}

        {look && flags.length ? (
          <p role="alert" className="acc-error">
            Please look at the highlighted answers above. You can correct them,
            or say that they are correct.
          </p>
        ) : null}
        {work.isError ? (
          <p role="alert" className="acc-error">
            {apiErrorMessage(work.error, FAILED)}
          </p>
        ) : null}
        <div className="acc-footer-row">
          <Button
            type="submit"
            size="lg"
            disabled={busy || (signing && !ticked)}
          >
            {busy
              ? 'Saving…'
              : signing
                ? c.form!.button
                : needsSignature(c)
                  ? 'Continue to the form'
                  : 'Send to our team'}
          </Button>
        </div>
      </form>

      {task ? <RequestQuestions task={task} /> : null}
    </Column>
  );
}
