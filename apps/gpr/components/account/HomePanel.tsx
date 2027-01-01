'use client';

import { useEffect } from 'react';
import type { AccountCase, AccountOpenTask } from '@/lib/account-api';
import { clarificationHref } from '@/lib/account-clarification';
import { ClarificationComplete } from './clarification/Complete';
import { REPLACEMENT_COPY, requestTitle } from '@/lib/account-requests';
import { signHref } from '@/lib/account-signing';
import { leavePayoutClaim, usePayoutClaim } from '@/lib/payout-claim';
import { childRaisingHref } from '@/lib/account-child-raising';
import { t } from '@/content/tokens';
import { SmartLink } from '@/components/marketing/ui/SmartLink';
import { formatLongDate, formatShortDate } from './format';
import {
  Card,
  Column,
  LinkButton,
  PageTitle,
  StageChip,
  TextLink,
} from './primitives';
import { AccountError, AccountLoading } from './AccountStates';
import { Stepper } from './Stepper';
import {
  endedView,
  headline,
  clientTodo,
  leftBehind,
  nothingToDo,
  shownCase,
  shownRejection,
  type TodoItem,
} from './home-state';
import { OtherCases, ShownCase } from './AccountCases';
import { RejectionPanel } from './RejectionPanel';
import { PaperOriginalsPanel } from './PaperOriginalsPanel';
import { PayoutTaskBanners } from './payout/PayoutTaskBanners';
import { usePayoutStateQuery } from './payout/usePayout';

export const HOME_COPY = {
  nextUpdate: {
    heading: 'Your next update',
    text: (date: string) =>
      `You'll hear from us by ${date}, even if we're still waiting for news.`,
  },
  anythingToDo: {
    heading: 'Anything for you to do',
    nothing: "Nothing at the moment. We'll let you know if that changes.",
    received: (date: string) =>
      `Thank you, we received your file on ${date}. We're checking it and will let you know if we need anything else.`,
    yourRequest: 'What we asked for',
    receivedAnswer: (date: string) =>
      `Thank you, we received your answer on ${date}. We're checking it and will let you know if we need anything else.`,
    receivedSignature: (date: string) =>
      `Thank you, you signed the documents on ${date}. We're checking them and will let you know if we need anything else.`,
    addAnother: 'Add another file',
    missing: 'What is still missing',
    onlyPart: (part: string) => `Only this is needed: ${part}`,
    needHelp: 'I need help',
    needTime: 'I need more time',
    helpAsked: (date: string) =>
      `You asked us for help on ${date}. We'll get back to you.`,
    expected: (date: string) => `You told us you need until ${date}.`,
  },
  whatNext: {
    heading: 'What we are doing next',
    text: (action: string, date: string) => `${action} by ${date}.`,
  },
  latest: { heading: 'The latest on your application', all: 'See all updates' },
  howLong: {
    heading: 'How long does it take',
    escrow:
      "That's the account at our partner law firm where your refund arrives before being transferred to you. These are past results among completed refunds; your own processing time may differ.",
    link: 'See our processing times',
    href: '/german-pension-refund-processing-time',
    approved:
      "Once your refund is approved, we'll guide you through reviewing the decision and authorising your payout. The transfer from the law firm's account to yours is a separate step.",
  },
  howWeKeepYouUpdated: {
    heading: 'How we keep you updated',
    text: "You'll hear from us at least every four weeks — even if we're still waiting for news — and sooner when there's a development you need to know about. If we're still waiting after three months, we'll contact the office to check where things stand. After six months without a decision, we review the next steps and send an update at least every two weeks.",
  },
  receivedALetter: {
    heading: 'Received a letter directly',
    text: "Please upload it here as soon as you can. We'll check what it means and take care of the next steps with you.",
    button: 'Upload a letter',
  },
  questions: {
    heading: 'Questions along the way',
    text: "You're welcome to reply to any of our emails. We'll help you make sense of anything that comes up.",
  },
  buttons: {
    uploadDocuments: 'Upload requested documents',
    answer: 'Answer',
    sign: 'Review and sign',
    questions: 'Answer the questions',
    uploadLetter: 'Upload a letter',
    contact: 'Contact us',
    allClaims: 'See your claims',
  },
} as const;

export function taskButton(task: AccountOpenTask) {
  if (task.button === 'upload_documents') {
    return {
      href: '/account/tasks/' + encodeURIComponent(task.id),
      label: task.replacement
        ? REPLACEMENT_COPY.button
        : HOME_COPY.buttons.uploadDocuments,
    };
  }
  if (task.button === 'answer') {
    return {
      href: '/account/tasks/' + encodeURIComponent(task.id),
      label: HOME_COPY.buttons.answer,
    };
  }
  if (task.button === 'sign') {
    return {
      href: signHref(task.id),
      label: HOME_COPY.buttons.sign,
    };
  }
  if (task.button === 'questions') {
    return {
      href:
        task.accepts === 'children'
          ? childRaisingHref(task.id)
          : clarificationHref(task.id),
      label: HOME_COPY.buttons.questions,
    };
  }
  if (task.button === 'upload_letter') {
    return {
      href: '/account/letters/new',
      label: HOME_COPY.buttons.uploadLetter,
    };
  }
  return null;
}

function TaskCard({
  tasks,
  payout,
  uploadedAt,
  loaded,
  nothing = HOME_COPY.anythingToDo.nothing,
}: {
  tasks: AccountOpenTask[];
  payout: TodoItem[];
  /** The client's copy of the decision, not checked yet. */
  uploadedAt: string | null;
  loaded: boolean;
  /** Shown when there is nothing to do. */
  nothing?: string;
}) {
  if (payout.length) {
    return (
      <>
        <Card title={HOME_COPY.anythingToDo.heading}>
          {payout.map((item) => (
            <div key={item.href + item.label}>
              <p>{item.text}</p>
              <div className="acc-actions">
                <LinkButton href={item.href}>{item.label}</LinkButton>
              </div>
            </div>
          ))}
        </Card>
        {tasks.map((task) => (
          <RequestCard key={task.id} task={task} />
        ))}
      </>
    );
  }
  // Never "nothing" alongside an open task, nor before we know.
  if (!tasks.length) {
    if (!loaded) return null;
    return (
      <Card title={HOME_COPY.anythingToDo.heading}>
        <p>
          {uploadedAt
            ? HOME_COPY.anythingToDo.received(formatLongDate(uploadedAt))
            : nothing}
        </p>
      </Card>
    );
  }
  return (
    <>
      {tasks.map((task) => (
        <RequestCard key={task.id} task={task} />
      ))}
    </>
  );
}

/** One request to the client; each has its own card. */
export function RequestCard({ task }: { task: AccountOpenTask }) {
  const button = taskButton(task);
  const copy = HOME_COPY.anythingToDo;
  if (task.receivedAt) {
    // Answered already: ATLAES checks it, then closes the request or asks
    // again. Don't ask the client a second time meanwhile.
    return (
      <Card title={HOME_COPY.anythingToDo.heading}>
        <span className="acc-chip acc-chip-ok">Received</span>
        <p>
          {(task.accepts === 'signature'
            ? copy.receivedSignature
            : task.accepts !== 'questions' &&
                (task.files.length || !task.answers.length)
              ? copy.received
              : copy.receivedAnswer)(formatLongDate(task.receivedAt))}
        </p>
        <p className="acc-card-muted">
          {HOME_COPY.anythingToDo.yourRequest}: {task.text}
        </p>
        {button &&
        !['text', 'signature', 'questions', 'children'].includes(
          task.accepts
        ) ? (
          <div className="acc-actions">
            <TextLink href={button.href}>
              {HOME_COPY.anythingToDo.addAnother}
            </TextLink>
          </div>
        ) : null}
      </Card>
    );
  }
  const title = requestTitle(task);
  return (
    <Card title={task.replacement ? REPLACEMENT_COPY.heading : copy.heading}>
      {task.dueDate ? (
        <span className="acc-chip acc-chip-warn acc-chip-due">
          Due by {formatShortDate(task.dueDate)}
        </span>
      ) : null}
      {title ? <p className="acc-tl-title">{title}</p> : null}
      <p>{task.text}</p>
      {task.reopenReason ? (
        <p>
          {copy.missing}: {task.reopenReason}
        </p>
      ) : null}
      {task.part ? <p>{copy.onlyPart(task.part)}</p> : null}
      {task.expectedDate ? (
        <p className="acc-card-muted">
          {copy.expected(formatLongDate(task.expectedDate))}
        </p>
      ) : null}
      {task.helpAskedAt ? (
        <p className="acc-card-muted">
          {copy.helpAsked(formatLongDate(task.helpAskedAt))}
        </p>
      ) : null}
      {button ? (
        <div className="acc-actions">
          <LinkButton href={button.href}>{button.label}</LinkButton>
        </div>
      ) : null}
      {button?.href.startsWith('/account/tasks/') || task.button === 'sign' ? (
        <p className="acc-card-muted">
          <TextLink href={button!.href + '#help'}>{copy.needHelp}</TextLink>
          {' · '}
          <TextLink href={button!.href + '#more-time'}>
            {copy.needTime}
          </TextLink>
        </p>
      ) : null}
    </Card>
  );
}

/** Figma "Task banner": amber strip above the header while a task is open. */
function TaskBanner({ task }: { task: AccountOpenTask }) {
  const button = taskButton(task);
  return (
    <div className="acc-banner" role="status">
      <div className="acc-banner-text">
        {task.dueDate ? (
          <p className="acc-banner-title">
            Due by {formatLongDate(task.dueDate)}
          </p>
        ) : null}
        <p className="acc-banner-body">{task.reopenReason ?? task.text}</p>
      </div>
      {button ? (
        <LinkButton href={button.href} size="sm">
          {button.label}
        </LinkButton>
      ) : null}
    </div>
  );
}

function LetterCard() {
  return (
    <Card title={HOME_COPY.receivedALetter.heading} as="h3" size="sm">
      <p>{HOME_COPY.receivedALetter.text}</p>
      <LinkButton href="/account/letters/new">
        {HOME_COPY.receivedALetter.button}
      </LinkButton>
    </Card>
  );
}

const LATEST_LIMIT = 3;

export function HomePanel({ data }: { data: AccountCase }) {
  // Status, tasks and money of one case: the one shown.
  const looked = usePayoutClaim();
  const claim = shownCase(data, looked);
  const leave = leftBehind(data, looked);
  useEffect(() => {
    if (leave) leavePayoutClaim(looked!);
  }, [leave, looked]);
  const query = usePayoutStateQuery(true, claim);
  const payout = query.data;
  const { title, lead } = headline(data, payout);
  const latest = data.latest.slice(0, LATEST_LIMIT);
  const tasks = data.openTasks;

  const ended = endedView(data, {
    data: payout,
    failed: query.isError,
  });
  if (ended === 'loading') return <AccountLoading />;
  if (ended === 'error')
    return (
      <AccountError error={query.error} onRetry={() => void query.refetch()} />
    );

  if (ended === 'stopped') {
    return (
      <Column>
        <OtherCases data={data} />
        <ShownCase data={data} />
        <PageTitle lead={lead}>{title}</PageTitle>
        <p>
          <TextLink href="/account/updates" className="acc-link-sm">
            {HOME_COPY.latest.all} →
          </TextLink>
        </p>
      </Column>
    );
  }

  const rejection = shownRejection(data, payout);
  if (rejection) {
    return (
      <Column>
        <OtherCases data={data} />
        <ShownCase data={data} />
        <RejectionPanel rejection={rejection} />
        {tasks.length ? (
          <TaskCard tasks={tasks} payout={[]} uploadedAt={null} loaded />
        ) : null}
        <LetterCard />
        <Card title={HOME_COPY.questions.heading} as="h3" size="sm">
          <p>{HOME_COPY.questions.text}</p>
        </Card>
        <p>
          <TextLink href="/account/updates" className="acc-link-sm">
            {HOME_COPY.latest.all} →
          </TextLink>
        </p>
      </Column>
    );
  }

  if (ended === 'closed') {
    return (
      <Column>
        <OtherCases data={data} />
        <ShownCase data={data} />
        <PageTitle lead={lead}>{title}</PageTitle>
        <div className="acc-actions">
          <LinkButton href="/contact-us">
            {HOME_COPY.buttons.contact}
          </LinkButton>
          <LinkButton href="/claims" variant="secondary">
            {HOME_COPY.buttons.allClaims}
          </LinkButton>
        </div>
        {/* Only when staff still need something from the client. */}
        {tasks.length ? (
          <TaskCard tasks={tasks} payout={[]} uploadedAt={null} loaded />
        ) : null}
        {/* The office's letter may still go to the client. */}
        <LetterCard />
        <p>
          <TextLink href="/account/updates" className="acc-link-sm">
            {HOME_COPY.latest.all} →
          </TextLink>
        </p>
      </Column>
    );
  }

  return (
    <Column>
      <OtherCases data={data} />
      <ShownCase data={data} />
      {tasks
        .filter((task) => !task.receivedAt)
        .map((task) => (
          <TaskBanner key={task.id} task={task} />
        ))}
      <PayoutTaskBanners claim={claim} />

      <PageTitle chip={<StageChip stage={data.stage} />} lead={lead}>
        {title}
      </PageTitle>

      <Stepper steps={data.stepper} />
      <ClarificationComplete />

      <div className="acc-grid">
        <div className="acc-stack">
          {data.nextClientUpdateDue ? (
            <Card title={HOME_COPY.nextUpdate.heading}>
              <p className="acc-card-big">
                By {formatLongDate(data.nextClientUpdateDue)}
              </p>
              <p className="acc-card-muted">
                {HOME_COPY.nextUpdate.text(
                  formatLongDate(data.nextClientUpdateDue)
                )}
              </p>
            </Card>
          ) : null}

          <PaperOriginalsPanel claimId={data.caseId} />

          <TaskCard
            tasks={tasks}
            payout={clientTodo(data, payout)}
            uploadedAt={payout?.decisionRequest.uploadedAt ?? null}
            loaded={!!payout}
            nothing={nothingToDo(data, HOME_COPY.anythingToDo.nothing)}
          />

          {data.nextOfficeAction ? (
            <Card title={HOME_COPY.whatNext.heading}>
              <p>
                {HOME_COPY.whatNext.text(
                  data.nextOfficeAction.label,
                  formatLongDate(data.nextOfficeAction.dueDate)
                )}
              </p>
            </Card>
          ) : null}

          {latest.length ? (
            <Card title={HOME_COPY.latest.heading} className="acc-card-latest">
              <ul className="acc-entries">
                {latest.map((entry, i) => (
                  <li key={entry.date + i} className="acc-entry">
                    <span className="acc-entry-date">
                      {formatShortDate(entry.date)}
                    </span>
                    <span className="acc-entry-text">{entry.text}</span>
                  </li>
                ))}
              </ul>
              <p>
                <TextLink href="/account/updates" className="acc-link-sm">
                  {HOME_COPY.latest.all} →
                </TextLink>
              </p>
            </Card>
          ) : null}
        </div>

        <aside className="acc-stack">
          <Card title={HOME_COPY.howLong.heading} as="h3" tone="tint" size="sm">
            <p>
              {t('TM-01.sentence')} {HOME_COPY.howLong.escrow}
            </p>
            <p>
              <SmartLink
                href={HOME_COPY.howLong.href}
                className="acc-link"
                darkClassName="acc-link"
              >
                {HOME_COPY.howLong.link}
              </SmartLink>
            </p>
            <p>{HOME_COPY.howLong.approved}</p>
          </Card>

          {data.updatesEnded ? null : (
            <Card
              title={HOME_COPY.howWeKeepYouUpdated.heading}
              as="h3"
              size="sm"
            >
              <p>{HOME_COPY.howWeKeepYouUpdated.text}</p>
            </Card>
          )}

          <LetterCard />

          <Card title={HOME_COPY.questions.heading} as="h3" size="sm">
            <p>{HOME_COPY.questions.text}</p>
          </Card>
        </aside>
      </div>
    </Column>
  );
}
