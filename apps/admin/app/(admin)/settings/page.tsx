'use client';

import { PageHeader } from '@/components/ui';
import { ManagerOnlyPage } from '@/components/ManagerOnly';
import { SettingsGroups } from '@/components/settings/SettingsGroups';

export default function SettingsPage() {
  return (
    <ManagerOnlyPage
      capability="settings.edit"
      title="Settings"
      message="Only managers can open the settings"
    >
      <PageHeader
        title="Settings"
        subtitle="Each section says what it counts for, what starts it and whom it reaches. Saved keys are never shown again."
      />
      <SettingsGroups />
    </ManagerOnlyPage>
  );
}
