import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import {
  SETTINGS_GROUPS,
  SETTINGS_SECTIONS,
  appliesTo,
  sectionsOf,
  settingsGroupOf,
  settingsHref,
  type SettingsSectionId,
} from '../../../../apps/admin/lib/settings-groups';
import {
  holidaysToAdd,
  publicHolidays,
} from '../../../../apps/admin/lib/public-holidays';
import {
  timerFields,
  timersBody,
  timersSummary,
} from '../../../../apps/admin/lib/payout-timer-rules';
import {
  DEFAULT_PAYOUT_TIMERS,
  DEFAULT_WORKING_CALENDAR,
  OPS_SETTING_KEYS,
} from '../services/ops-settings';
import { berlinHolidays } from './berlin-holidays';

const ADMIN = join(__dirname, '../../../../apps/admin');
const COMPONENTS = join(ADMIN, 'components');
const MAP = readFileSync(
  join(COMPONENTS, 'settings/SettingsSections.tsx'),
  'utf8'
);

/** Section id → component and its file, as the page wires them. */
const wired = new Map(
  [...MAP.matchAll(/^ {2}'?([a-z0-9-]+)'?: (\w+),$/gm)].map(([, id, name]) => {
    const from = [
      ...MAP.matchAll(/import \{([^}]+)\} from '@\/components\/([^']+)'/g),
    ].find((m) => m[1].split(',').some((n) => n.trim() === name));
    return [id, { name, file: from?.[2] ?? '' }];
  })
);
const sourceOf = (file: string) =>
  readFileSync(join(COMPONENTS, `${file}.tsx`), 'utf8');
/** The file and the components it uses. */
const withParts = (file: string): string => {
  const own = sourceOf(file);
  const parts = [...own.matchAll(/from '@\/components\/([^']+)'/g)]
    .map((m) => m[1])
    .filter((f) => f !== 'ui' && existsSync(join(COMPONENTS, `${f}.tsx`)));
  return [own, ...parts.map(sourceOf)].join('\n');
};

// What the one long page showed before the groups (base bf07ecf), by title.
const BEFORE: [title: string, id: SettingsSectionId][] = [
  ['PayoutSigningCard', 'payout-signing'],
  ['PayoutServiceCard: names', 'client-names'],
  ['PayoutServiceCard: late SummitFX', 'summitfx-stall'],
  ['SummitFxPortalCard', 'summitfx-portal'],
  ['PayoutCompletionCard', 'payout-completion'],
  ['ApplicationRemindersCard', 'application-reminders'],
  ['DocumentRemindersSettingsCard', 'document-reminders'],
  ['DueDateRemindersSettingsCard', 'due-date-reminders'],
  ['InactiveOrdersSettingsCard', 'inactive-orders'],
  ['IdentityWindowSettingsCard', 'identity-window'],
  ['PaperOriginalsSettingsCard', 'paper-originals'],
  ['RefundConfirmationCard', 'refund-confirmation'],
  ['PayoutAccountsCard', 'payout-accounts'],
  ['OpsSettingsCard', 'direct-filing'],
  ['PayoutEmailSettingsCard: days GPR', 'payout-reminders'],
  ['PayoutEmailSettingsCard: days bAV', 'payout-reminders-companypension'],
  ['PayoutEmailSettingsCard: reviews GPR', 'reviews'],
  ['PayoutEmailSettingsCard: reviews bAV', 'reviews-companypension'],
  ['WorkingCalendarCard', 'working-calendar'],
  ['RefundDocumentsCard', 'refund-documents'],
  ['LexwareCard', 'lexware'],
  ['TeamAccessCard', 'law-firms'],
  ['StaffRolesCard', 'staff-roles'],
  ['StaffTaskOwnersCard', 'task-owners'],
  ['StaffTargetsCard', 'task-targets'],
  ['StatementWarningCard', 'statement-warning'],
  ['StatementConfirmCard', 'statement-booking'],
  ['LetterTranslationCard', 'letter-translation'],
  ['LawFirmMonitorSettingsCard', 'law-firm-monitor'],
  ['A1002ValidityCard', 'a1002-validity'],
  ['IntakeChecksCard', 'intake-checks'],
  ['ManualApplicationSettingsCard', 'manual-application'],
  ['RefilingSettingsCard', 'second-application'],
  ['FriendReferralsSettingsCard', 'friend-referrals'],
  ['SurvivorPacksSettingsCard', 'survivor-packs'],
  ['OfficeCallSettingsCard: days', 'office-calls'],
  ['OfficeCallSettingsCard: offices', 'pension-offices'],
  ['ObjectionSettingsCard', 'objections'],
  ['OtherRefundsSettingsCard', 'other-refunds'],
  ['AbsenceCoverCard', 'absence-cover'],
  ['ScheduledRunsCard', 'scheduled-runs'],
  ['CustomerViewLog', 'customer-views'],
  ['EligibilityExclusionsCard', 'eligibility-rules'],
  ['DirectoriesCard', 'directories'],
];

describe('settings in eight groups', () => {
  it('are the groups of the handover, in its order', () => {
    expect(SETTINGS_GROUPS.map((g) => g.label)).toEqual([
      'Team & permissions',
      'Tasks & deadlines',
      'Applications & reminders',
      'Customer communication',
      'Payments & invoicing',
      'Eligibility & directories',
      'Privacy & retention',
      'Integrations',
    ]);
  });

  it('every section is shown in exactly one group', () => {
    const shown = SETTINGS_GROUPS.flatMap((g) => {
      const { main, other } = sectionsOf(g.key);
      expect(main.length + other.length).toBeGreaterThan(0);
      return [...main, ...other].map((s) => s.id);
    });
    expect(new Set(shown).size).toBe(shown.length);
    expect([...shown].sort()).toEqual(
      SETTINGS_SECTIONS.map((s) => s.id).sort()
    );
  });

  it('no section of the long page is lost; new ones may be added', () => {
    expect(SETTINGS_SECTIONS.map((s) => s.id)).toEqual(
      expect.arrayContaining(BEFORE.map(([, id]) => id))
    );
  });

  it('nothing is shown outside the groups, whatever it saves with', () => {
    // The JSX tags of a file; `useState<Group>` and the like are no tags.
    const tags = (file: string) => [
      ...new Set(
        [
          ...readFileSync(join(ADMIN, file), 'utf8').matchAll(
            /(?<![\w)\]])<([A-Za-z][\w.]*)/g
          ),
        ].map((m) => m[1])
      ),
    ];
    const components = (file: string) =>
      tags(file)
        .filter((t) => /^[A-Z]/.test(t))
        .sort();
    const hint = 'a card belongs in SettingsSections.tsx, see settings-groups';
    expect(tags('app/(admin)/settings/page.tsx').sort(), hint).toEqual([
      'ManagerOnlyPage',
      'PageHeader',
      'SettingsGroups',
    ]);
    expect(components('components/settings/SettingsGroups.tsx'), hint).toEqual([
      'Group',
      'SettingsSectionView',
    ]);
    expect(
      components('components/settings/SettingsSections.tsx'),
      hint
    ).toEqual(['Component']);
  });

  it('every section has its own component, and it exists', () => {
    expect([...wired.keys()].sort()).toEqual(
      SETTINGS_SECTIONS.map((s) => s.id).sort()
    );
    for (const { name, file } of wired.values())
      expect(sourceOf(file)).toMatch(
        new RegExp(`export (function|const) ${name}\\b`)
      );
    const names = [...wired.values()].map((w) => w.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('every saved setting is edited in a section that is in a group', () => {
    const listed = new Set(SETTINGS_SECTIONS.flatMap((s) => s.keys ?? []));
    expect([...listed].sort()).toEqual([...OPS_SETTING_KEYS].sort());
    for (const s of SETTINGS_SECTIONS)
      for (const key of s.keys ?? []) {
        // Set on the page this section links to.
        if (key === 'retention_trial_runs') continue;
        if (key === 'older_payout_mails') continue;
        expect(withParts(wired.get(s.id)!.file), `${s.id}: ${key}`).toContain(
          `'${key}'`
        );
      }
  });

  it('a component that edits a setting is on the page', () => {
    const files = readdirSync(COMPONENTS, { recursive: true })
      .map(String)
      .filter((f) => f.endsWith('.tsx'))
      .map((f) => f.slice(0, -4));
    const onPage = [...wired.values()].map((w) => withParts(w.file)).join('\n');
    const editors = files.filter((f) =>
      /saveOpsSetting\(\s*'/.test(sourceOf(f))
    );
    expect(editors.length).toBeGreaterThan(25);
    for (const f of editors) expect(onPage, f).toContain(sourceOf(f));
  });

  it('what the handover names is where it says', () => {
    const groupOf = (id: SettingsSectionId) => settingsGroupOf(id, null);
    expect(groupOf('absence-cover')).toBe('team');
    expect(groupOf('law-firms')).toBe('team');
    expect(groupOf('working-calendar')).toBe('tasks');
    expect(groupOf('client-names')).toBe('communication');
    // "Move the two-working-day SummitFX control here."
    expect(groupOf('summitfx-stall')).toBe('payments');
    expect(groupOf('refund-documents')).toBe('payments');
    expect(groupOf('pension-offices')).toBe('eligibility');
    expect(groupOf('directories')).toBe('eligibility');
    expect(groupOf('retention')).toBe('privacy');
    expect(groupOf('lexware')).toBe('integrations');
    // "Hide direct-filing operator controls for launch GPR."
    expect(
      SETTINGS_SECTIONS.filter((s) => s.service === 'other').map((s) => s.id)
    ).toEqual(
      expect.arrayContaining([
        'direct-filing',
        'reviews-companypension',
        'payout-reminders-companypension',
      ])
    );
  });

  it('every section says what it counts for, what starts it, whom it reaches', () => {
    for (const s of SETTINGS_SECTIONS)
      for (const text of [appliesTo(s), s.trigger, s.recipient])
        expect(text.trim(), s.id).not.toBe('');
  });
});

describe('links to the settings', () => {
  it('a section opens its group, also without ?group= or with another', () => {
    expect(settingsGroupOf('eligibility-rules', null)).toBe('eligibility');
    expect(settingsGroupOf('eligibility-rules', 'team')).toBe('eligibility');
    expect(settingsHref('eligibility-rules')).toBe(
      '/settings?group=eligibility#eligibility-rules'
    );
  });

  it('?group= opens a group; anything unknown opens the first', () => {
    expect(settingsGroupOf('', 'payments')).toBe('payments');
    expect(settingsGroupOf('nothing', 'payments')).toBe('payments');
    expect(settingsGroupOf('', null)).toBe('team');
    expect(settingsGroupOf('', 'constructor')).toBe('team');
  });

  it('links in the admin and in e-mails name a section that exists', () => {
    const mail = readFileSync(
      join(__dirname, '../services/payout-accounts.ts'),
      'utf8'
    );
    const [, group, id] = mail.match(/\/settings\?group=(\w+)#([\w-]+)/)!;
    expect(settingsHref(id as SettingsSectionId)).toBe(
      `/settings?group=${group}#${id}`
    );
  });
});

describe('payout days, one service at a time', () => {
  const gpr = { ...DEFAULT_PAYOUT_TIMERS.gpr };

  it('GPR does not show the ten-day values of CompanyPension', () => {
    const keys = timerFields('gpr').map((f) => f.key);
    expect(keys).not.toContain('missingFundsDays');
    expect(keys).not.toContain('missingDecisionDays');
    expect(keys).toEqual(
      expect.arrayContaining(['lateReviewDays', 'reviewReminderDaysBefore'])
    );
    expect(timersSummary('gpr', gpr).join()).not.toMatch(/missing/i);
    expect(timersSummary('bav', DEFAULT_PAYOUT_TIMERS.bav).join()).toMatch(
      /Funds missing after \(calendar days\): 10/
    );
  });

  it('GPR sends neither those values nor the other service', () => {
    const body = timersBody('gpr', gpr, '3, 7,14');
    expect(Object.keys(body)).toEqual(['gpr']);
    expect(body.gpr).toEqual({
      reminderDays: [3, 7, 14],
      followUpDays: 21,
      arrivalCheckWorkingDays: 2,
      lateReviewDays: 7,
      reviewReminderDaysBefore: 3,
      directArrivalWorkingDays: null,
    });
    expect(timersBody('bav', DEFAULT_PAYOUT_TIMERS.bav, '7, 14').bav).toEqual(
      DEFAULT_PAYOUT_TIMERS.bav
    );
  });

  it('an empty direct arrival means that staff enter the date', () => {
    expect(timersSummary('gpr', gpr)).toContain(
      'Direct payment arrival: staff enter the date'
    );
  });
});

describe('public holidays for the working calendar', () => {
  it('are the ones in Berlin, for any year', () => {
    for (const year of [2026, 2027, 2028, 2030, 2038])
      expect(publicHolidays(year).map((d) => d.date)).toEqual(
        berlinHolidays(year).sort()
      );
    expect(publicHolidays(2027)).toEqual(
      DEFAULT_WORKING_CALENDAR.closures.filter((c) => c.date.startsWith('2027'))
    );
  });

  it('offers 2028 next, without the day that is listed', () => {
    const next = holidaysToAdd(DEFAULT_WORKING_CALENDAR.closures, 2027)!;
    expect(next.year).toBe(2028);
    expect(next.days.map((d) => d.date)).toEqual([
      '2028-03-08',
      '2028-04-14',
      '2028-04-17',
      '2028-05-01',
      '2028-05-25',
      '2028-06-05',
      '2028-10-03',
      '2028-12-25',
      '2028-12-26',
    ]);
  });

  it('still offers a year of which only 8 March was added by hand', () => {
    const byHand = { date: '2028-03-08', label: 'By hand' };
    const next = holidaysToAdd(
      [...DEFAULT_WORKING_CALENDAR.closures, byHand],
      2027
    )!;
    expect(next.year).toBe(2028);
    expect(next.days.map((d) => d.date)).not.toContain('2028-03-08');
    // A saved calendar of this year without it is left as it is.
    const saved = publicHolidays(2027).filter((d) => d.date !== '2027-03-08');
    expect(holidaysToAdd(saved, 2027)!.year).toBe(2028);
  });

  it('does not bring back a holiday that was taken out', () => {
    const closures = [2027, 2028, 2029]
      .flatMap(publicHolidays)
      .filter((d) => d.date !== '2027-05-06');
    expect(holidaysToAdd(closures, 2027)).toBeNull();
  });
});
