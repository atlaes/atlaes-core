'use client';

import { AccountStateView } from '@/components/account/AccountStates';
import { formatLongDate, todayIso } from '@/components/account/format';
import { taskButton } from '@/components/account/HomePanel';
import {
  BackLink,
  Card,
  Column,
  LinkButton,
  PageTitle,
} from '@/components/account/primitives';
import { useAccountView } from '@/components/account/useAccountView';
import { dueSentence, owedTasks, requestTitle } from '@/lib/account-requests';

/** Ours, to be confirmed. */
const COPY = {
  title: 'Documents we still need',
  lead: 'You can upload them one by one, in any order. Everything you have already sent is saved.',
  none: 'Nothing is missing right now',
  noneText:
    'Your application overview shows anything that still needs your attention.',
  back: '← Back to your application',
};

/** What the client still owes, and only that: the link in the reminders. */
export default function OpenItemsPage() {
  const view = useAccountView('/account/open-items');
  if (view.state !== 'ready') return <AccountStateView view={view} />;
  const tasks = owedTasks(view.data.openTasks);
  return (
    <Column width={640}>
      <BackLink href="/account">{COPY.back}</BackLink>
      <PageTitle lead={tasks.length ? COPY.lead : undefined}>
        {COPY.title}
      </PageTitle>
      {tasks.length ? null : (
        <Card title={COPY.none}>
          <p className="acc-card-muted">{COPY.noneText}</p>
        </Card>
      )}
      {tasks.map((task) => {
        const button = taskButton(task);
        const title = requestTitle(task);
        return (
          <Card key={task.id}>
            {title ? <p className="acc-tl-title">{title}</p> : null}
            <p>{task.reopenReason ?? task.text}</p>
            {task.dueDate ? (
              <p className="acc-card-muted">
                {dueSentence(task.dueDate, todayIso(), formatLongDate)}
              </p>
            ) : null}
            {task.expectedDate ? (
              <p className="acc-card-muted">
                You told us you need until {formatLongDate(task.expectedDate)}.
              </p>
            ) : null}
            {button ? (
              <div className="acc-actions">
                <LinkButton href={button.href}>{button.label}</LinkButton>
              </div>
            ) : null}
          </Card>
        );
      })}
    </Column>
  );
}
