import type { OpsSetting } from '@/lib/ops-settings-api';
import { formatDate } from '@/components/ui';

/** Who changed a setting last; one record for both services. */
export function SettingChanged({
  setting,
  shared = false,
}: {
  setting: OpsSetting;
  shared?: boolean;
}) {
  return (
    <p className="text-xs text-gray-500">
      {setting.updatedAt
        ? `Changed ${formatDate(setting.updatedAt, true)}${setting.updatedByEmail ? ` by ${setting.updatedByEmail}` : ''}${shared ? ' (GPR or CompanyPension)' : ''}`
        : 'Default, not changed yet'}
    </p>
  );
}
