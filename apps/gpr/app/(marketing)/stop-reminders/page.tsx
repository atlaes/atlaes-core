import type { Metadata } from 'next';
import '@/components/marketing/home/home.css';
import {
  STOP_REMINDERS,
  STOP_REMINDERS_META,
} from '@/content/pages/stop-reminders';
import { CoreHero } from '../_core/CoreHero';
import '../_core/core.css';
import { StopReminders } from './StopReminders';

/** Reached from the link in the reminder e-mails only. */
export const metadata: Metadata = {
  title: STOP_REMINDERS_META.title,
  description: STOP_REMINDERS_META.description,
  robots: { index: false, follow: false },
};

export default function StopRemindersRoute() {
  return (
    <article className="mk-core">
      <CoreHero
        crumbs={STOP_REMINDERS.crumbs}
        eyebrow={STOP_REMINDERS.eyebrow}
        title={STOP_REMINDERS.h1}
      >
        <p className="mk-core-lead">{STOP_REMINDERS.lead}</p>
      </CoreHero>
      <section className="mk-hs mk-tone-surface">
        <div className="mk-container">
          <StopReminders />
        </div>
      </section>
    </article>
  );
}
