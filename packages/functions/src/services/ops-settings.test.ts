import { afterEach, describe, expect, it, vi } from 'vitest';
import { db } from '../utils/db';
import {
  OpsSettingsService,
  clearOpsSettingsCache,
  defaultPayoutSigning,
} from './ops-settings';

afterEach(() => {
  vi.restoreAllMocks();
  clearOpsSettingsCache();
});

describe('signing of payment instructions', () => {
  it('is paused by default in production only', () => {
    expect(defaultPayoutSigning('production')).toEqual({ paused: true });
    expect(defaultPayoutSigning('staging')).toEqual({ paused: false });
    expect(defaultPayoutSigning(undefined)).toEqual({ paused: false });
  });

  it('counts as paused when the setting cannot be read', async () => {
    clearOpsSettingsCache();
    vi.spyOn(db, 'select').mockImplementation(() => {
      throw new Error('no database');
    });
    expect(await OpsSettingsService.signingPaused()).toBe(true);
  });
});
