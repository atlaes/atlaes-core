'use client';

import { useState } from 'react';
import { useParams } from 'next/navigation';
import { CheckCircle } from 'lucide-react';
import Link from 'next/link';
import { apiErrorMessage } from '@/lib/account-api';
import {
  answerProblem,
  dueSentence,
  REPLACEMENT_COPY,
  requestTitle,
} from '@/lib/account-requests';
import { clarificationHref } from '@/lib/account-clarification';
import { signHref } from '@/lib/account-signing';
import { childRaisingHref } from '@/lib/account-child-raising';
import { AccountStateView } from '@/components/account/AccountStates';
import { Dropzone } from '@/components/account/Dropzone';
import { formatLongDate, todayIso } from '@/components/account/format';
import { RequestQuestions } from '@/components/account/RequestQuestions';
import {
  BackLink,
  Button,
  Card,
  Column,
  LinkButton,
  PageTitle,
} from '@/components/account/primitives';
import {
  useAccountView,
  useAnswerTaskMutation,
} from '@/components/account/useAccountView';

const BUTTON_LABEL = 'Upload requested documents';
const ANSWER_LABEL = 'Answer';

export default function TaskUploadPage() {
  const params = useParams();
  const taskId = typeof params.id === 'string' ? params.id : '';
  const view = useAccountView('/account/tasks/' + taskId, taskId || null);
  const [answer, setAnswer] = useState('');
  const upload = useAnswerTaskMutation(taskId, () => setAnswer(''));
  const [files, setFiles] = useState<File[]>([]);
  const [formError, setFormError] = useState<string | null>(null);

  if (view.state !== 'ready') return <AccountStateView view={view} />;

  const task = view.data.openTasks.find((t) => t.id === taskId);
  const textOnly = task?.accepts === 'text';
  const uploadLabel = task?.replacement
    ? REPLACEMENT_COPY.button
    : BUTTON_LABEL;
  const title = textOnly ? ANSWER_LABEL : uploadLabel;

  if (upload.isSuccess) {
    return (
      <Column width={640}>
        <PageTitle>{title}</PageTitle>
        <Card>
          <div className="acc-success">
            <CheckCircle className="acc-success-icon" aria-hidden />
            <div className="acc-card-body">
              <p className="acc-tl-title">
                {files.length
                  ? 'Thank you — we have your documents.'
                  : 'Thank you — we have your answer.'}
              </p>
              <p className="acc-card-muted">
                We&apos;re checking them and will let you know if we need
                anything else.
              </p>
            </div>
          </div>
          <div className="acc-actions">
            <LinkButton href="/account">Back to your application</LinkButton>
          </div>
        </Card>
      </Column>
    );
  }

  if (!task) {
    return (
      <Column width={640}>
        <BackLink href="/account">← Back to your application</BackLink>
        <PageTitle>{BUTTON_LABEL}</PageTitle>
        <Card title="This task is no longer open">
          <p className="acc-card-muted">
            There is nothing for you to do here right now. Your application
            overview shows anything that still needs your attention.
          </p>
          <div className="acc-actions">
            <LinkButton href="/account">Back to your application</LinkButton>
          </div>
        </Card>
      </Column>
    );
  }

  if (task.accepts === 'signature') {
    return (
      <Column width={640}>
        <BackLink href="/account">← Back to your application</BackLink>
        <PageTitle>Review and sign</PageTitle>
        <Card>
          <p>{task.text}</p>
          <div className="acc-actions">
            <LinkButton href={signHref(task.id)}>Review and sign</LinkButton>
          </div>
        </Card>
      </Column>
    );
  }

  if (task.accepts === 'questions' || task.accepts === 'children') {
    const children = task.accepts === 'children';
    return (
      <Column width={640}>
        <BackLink href="/account">← Back to your application</BackLink>
        <PageTitle>
          {children
            ? 'Questions about raising your children'
            : (task.title ?? 'Answer the questions')}
        </PageTitle>
        <Card>
          <p>{task.text}</p>
          <div className="acc-actions">
            <LinkButton
              href={
                children
                  ? childRaisingHref(task.id)
                  : clarificationHref(task.id)
              }
            >
              Answer the questions
            </LinkButton>
          </div>
        </Card>
      </Column>
    );
  }

  const busy = upload.isPending;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const problem = answerProblem(task.accepts, files.length, answer);
    if (problem) {
      setFormError(problem);
      return;
    }
    upload.mutate({ files, answer });
  };

  return (
    <Column width={640}>
      <PageTitle>{title}</PageTitle>

      <form onSubmit={submit} noValidate className="acc-form">
        {task.receivedAt ? (
          <Card>
            <div className="acc-success">
              <CheckCircle className="acc-success-icon" aria-hidden />
              <div className="acc-card-body">
                <p className="acc-tl-title">
                  {task.files.length || !task.answers.length
                    ? 'We received your file on '
                    : 'We received your answer on '}
                  {formatLongDate(task.receivedAt)}.
                </p>
                <p className="acc-card-muted">
                  We&apos;re checking it and will let you know if we need
                  anything else. Only {textOnly ? 'write' : 'add a file'} here
                  if something was missing.
                </p>
              </div>
            </div>
          </Card>
        ) : null}
        <div className="acc-task-box">
          {task.dueDate ? (
            <p className="acc-banner-title">
              {dueSentence(task.dueDate, todayIso(), formatLongDate)}
            </p>
          ) : null}
          {task.title ? (
            <p className="acc-banner-title">{requestTitle(task)}</p>
          ) : null}
          <p>{task.text}</p>
          {task.reopenReason ? (
            <p>What is still missing: {task.reopenReason}</p>
          ) : null}
          {task.part ? <p>Only this is needed: {task.part}</p> : null}
          {task.form?.url ? (
            <p>
              <a
                href={task.form.url}
                target="_blank"
                rel="noreferrer"
                className="acc-link"
              >
                Download the form ({task.form.fileName})
              </a>
            </p>
          ) : null}
        </div>

        {task.accepts !== 'files' ? (
          <div className="acc-field">
            <label htmlFor="task-answer" className="acc-label">
              Your answer
            </label>
            <textarea
              id="task-answer"
              rows={6}
              maxLength={5000}
              className="acc-input"
              value={answer}
              disabled={busy}
              onChange={(e) => setAnswer(e.target.value)}
            />
          </div>
        ) : null}

        {textOnly ? null : (
          <Dropzone
            files={files}
            onChange={setFiles}
            multiple
            disabled={busy}
            label="Drag your documents here or choose files"
            id="task-files"
          />
        )}

        {formError || upload.isError ? (
          <p role="alert" className="acc-error">
            {formError ||
              apiErrorMessage(
                upload.error,
                'The upload did not go through. Please try again.'
              )}
          </p>
        ) : null}

        <div className="acc-footer-row">
          <Link href="/account" className="acc-footer-back">
            ← Back to your application
          </Link>
          <Button type="submit" size="lg" disabled={busy}>
            {busy
              ? textOnly
                ? 'Sending…'
                : 'Uploading…'
              : task.accepts !== 'files'
                ? 'Send'
                : task.receivedAt
                  ? 'Add this file'
                  : uploadLabel}
          </Button>
        </div>
      </form>

      <RequestQuestions task={task} />
    </Column>
  );
}
