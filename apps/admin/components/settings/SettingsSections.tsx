'use client';

import type { ComponentType } from 'react';
import {
  appliesTo,
  type SettingsSection,
  type SettingsSectionId,
} from '@/lib/settings-groups';
import { StaffRolesCard } from '@/components/StaffRolesCard';
import { TeamAccessCard } from '@/components/TeamAccessCard';
import { AbsenceCoverCard } from '@/components/AbsenceCoverCard';
import { CustomerViewLog } from '@/components/CustomerView';
import { StaffTaskOwnersCard } from '@/components/StaffTaskOwnersCard';
import { StaffTargetsCard } from '@/components/StaffTargetsCard';
import { WorkingCalendarCard } from '@/components/WorkingCalendarCard';
import { OfficeCallSettingsCard } from '@/components/OfficeCallSettingsCard';
import { ObjectionSettingsCard } from '@/components/ObjectionSettingsCard';
import { LawFirmMonitorSettingsCard } from '@/components/LawFirmMonitorSettingsCard';
import { ScheduledRunsCard } from '@/components/ScheduledRunsCard';
import { AfterUpdateCard } from '@/components/AfterUpdateCard';
import { ApplicationRemindersCard } from '@/components/ApplicationRemindersCard';
import { IdentityWindowSettingsCard } from '@/components/IdentityWindowSettingsCard';
import { DocumentRemindersSettingsCard } from '@/components/DocumentRemindersSettingsCard';
import { DueDateRemindersSettingsCard } from '@/components/DueDateRemindersSettingsCard';
import { InactiveOrdersSettingsCard } from '@/components/InactiveOrdersSettingsCard';
import { IntakeChecksCard } from '@/components/IntakeChecksCard';
import { A1002ValidityCard } from '@/components/A1002ValidityCard';
import { PaperOriginalsSettingsCard } from '@/components/PaperOriginalsSettingsCard';
import { SurvivorPacksSettingsCard } from '@/components/SurvivorPacksSettingsCard';
import { ManualApplicationSettingsCard } from '@/components/ManualApplicationSettingsCard';
import { RefilingSettingsCard } from '@/components/RefilingSettingsCard';
import { OpsSettingsCard } from '@/components/OpsSettingsCard';
import { ClientNamesCard } from '@/components/settings/ClientNamesCard';
import { LetterTranslationCard } from '@/components/letters/LetterTranslationCard';
import { RefundConfirmationCard } from '@/components/RefundConfirmationCard';
import {
  CompanyPensionReviewLinksCard,
  GprReviewLinksCard,
} from '@/components/settings/ReviewLinksCard';
import { OtherRefundsSettingsCard } from '@/components/OtherRefundsSettingsCard';
import { FriendReferralsSettingsCard } from '@/components/FriendReferralsSettingsCard';
import { PayoutSigningCard } from '@/components/PayoutSigningCard';
import { PayoutAccountsCard } from '@/components/PayoutAccountsCard';
import {
  CompanyPensionPayoutTimersCard,
  GprPayoutTimersCard,
} from '@/components/settings/PayoutTimersCard';
import { RefundDocumentsCard } from '@/components/RefundDocumentsCard';
import { SummitFxStallCard } from '@/components/settings/SummitFxStallCard';
import { SummitFxPortalCard } from '@/components/SummitFxPortalCard';
import { PayoutCompletionCard } from '@/components/PayoutCompletionCard';
import { StatementWarningCard } from '@/components/StatementWarningCard';
import { StatementConfirmCard } from '@/components/StatementConfirmCard';
import { EligibilityExclusionsCard } from '@/components/EligibilityExclusionsCard';
import { PensionOfficesCard } from '@/components/settings/PensionOfficesCard';
import { DirectoriesCard } from '@/components/DirectoriesCard';
import { PrivacyRetentionCard } from '@/components/settings/PrivacyRetentionCard';
import { LexwareCard } from '@/components/settings/LexwareCard';

/** The component of every section; the type asks for each one. */
const COMPONENTS: Record<SettingsSectionId, ComponentType> = {
  'staff-roles': StaffRolesCard,
  'law-firms': TeamAccessCard,
  'absence-cover': AbsenceCoverCard,
  'customer-views': CustomerViewLog,
  'task-owners': StaffTaskOwnersCard,
  'task-targets': StaffTargetsCard,
  'working-calendar': WorkingCalendarCard,
  'office-calls': OfficeCallSettingsCard,
  objections: ObjectionSettingsCard,
  'law-firm-monitor': LawFirmMonitorSettingsCard,
  'scheduled-runs': ScheduledRunsCard,
  'after-update': AfterUpdateCard,
  'application-reminders': ApplicationRemindersCard,
  'identity-window': IdentityWindowSettingsCard,
  'document-reminders': DocumentRemindersSettingsCard,
  'due-date-reminders': DueDateRemindersSettingsCard,
  'inactive-orders': InactiveOrdersSettingsCard,
  'intake-checks': IntakeChecksCard,
  'a1002-validity': A1002ValidityCard,
  'paper-originals': PaperOriginalsSettingsCard,
  'survivor-packs': SurvivorPacksSettingsCard,
  'manual-application': ManualApplicationSettingsCard,
  'second-application': RefilingSettingsCard,
  'direct-filing': OpsSettingsCard,
  'client-names': ClientNamesCard,
  'letter-translation': LetterTranslationCard,
  'refund-confirmation': RefundConfirmationCard,
  reviews: GprReviewLinksCard,
  'other-refunds': OtherRefundsSettingsCard,
  'friend-referrals': FriendReferralsSettingsCard,
  'reviews-companypension': CompanyPensionReviewLinksCard,
  'payout-signing': PayoutSigningCard,
  'payout-accounts': PayoutAccountsCard,
  'payout-reminders': GprPayoutTimersCard,
  'refund-documents': RefundDocumentsCard,
  'summitfx-stall': SummitFxStallCard,
  'summitfx-portal': SummitFxPortalCard,
  'payout-completion': PayoutCompletionCard,
  'statement-warning': StatementWarningCard,
  'statement-booking': StatementConfirmCard,
  'payout-reminders-companypension': CompanyPensionPayoutTimersCard,
  'eligibility-rules': EligibilityExclusionsCard,
  'pension-offices': PensionOfficesCard,
  directories: DirectoriesCard,
  retention: PrivacyRetentionCard,
  lexware: LexwareCard,
};

/** One section, with what it counts for, what sets it off and for whom. */
export function SettingsSectionView({
  section,
}: {
  section: SettingsSection & { id: SettingsSectionId };
}) {
  const Component = COMPONENTS[section.id];
  const facts = [
    ['Counts for', appliesTo(section)],
    ['Starts with', section.trigger],
    ['Reaches', section.recipient],
  ];
  return (
    <div id={section.id} className="scroll-mt-6">
      <Component />
      <dl className="mt-1.5 grid grid-cols-[max-content_1fr] gap-x-3 px-4 text-xs text-gray-500">
        {facts.map(([name, text]) => (
          <div key={name} className="contents">
            <dt>{name}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
