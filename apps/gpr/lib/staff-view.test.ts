import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { apiClient, apiErrorMessage } from './api';
import {
  ENDED_TEXT,
  READ_ONLY_TEXT,
  STAFF_VIEW_KEY,
  codeFromHash,
  endStaffView,
  isOver,
  readStaffView,
  saveStaffView,
  staffViewShows,
} from './staff-view';

class MemoryStorage {
  data = new Map<string, string>();
  getItem = (k: string) => this.data.get(k) ?? null;
  setItem = (k: string, v: string) => void this.data.set(k, v);
  removeItem = (k: string) => void this.data.delete(k);
}

const CLAIM = '11111111-2222-4333-8444-555555555555';
const view = (over = {}) => ({
  token: 'cview_abc',
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  claimId: CLAIM,
  startPath: '/account',
  returnUrl: `https://admin.example.com/claims/${CLAIM}`,
  accountShowsOtherClaim: false,
  ...over,
});

let session: MemoryStorage;
let local: MemoryStorage;
/** What would have gone over the network. */
let sent: InternalAxiosRequestConfig[];
let status = 200;

beforeEach(() => {
  session = new MemoryStorage();
  local = new MemoryStorage();
  // The browser also holds a real client session.
  local.setItem('accessToken', 'client-access');
  local.setItem('refreshToken', 'client-refresh');
  vi.stubGlobal('sessionStorage', session);
  vi.stubGlobal('localStorage', local);
  vi.stubGlobal('window', {
    sessionStorage: session,
    localStorage: local,
    location: { pathname: '/account', search: '', href: '/account' },
    dispatchEvent: () => true,
  });
  sent = [];
  status = 200;
  apiClient.defaults.adapter = async (config) => {
    sent.push(config);
    const response = {
      data: {},
      status,
      statusText: '',
      headers: {},
      config,
    };
    if (status >= 400)
      throw new AxiosError('failed', '', config, null, response);
    return response;
  };
});
afterEach(() => vi.unstubAllGlobals());

const clientSessionUntouched = () =>
  expect(Object.fromEntries(local.data)).toEqual({
    accessToken: 'client-access',
    refreshToken: 'client-refresh',
  });

describe('requests in a staff tab', () => {
  it('carry the staff access, which is kept in the tab only', async () => {
    saveStaffView(view());
    await apiClient.get('/claims');
    expect(sent[0].headers.Authorization).toBe('Bearer cview_abc');
    expect([...session.data.keys()]).toEqual([STAFF_VIEW_KEY]);
    clientSessionUntouched();
  });

  it('never leave when they would change something', async () => {
    saveStaffView(view());
    for (const send of [
      () => apiClient.post('/claims', {}),
      () => apiClient.put('/claims/x/steps/y', {}),
      () => apiClient.patch('/x', {}),
      () => apiClient.delete('/x'),
    ]) {
      const error = await send().catch((e) => e);
      expect(apiErrorMessage(error, 'x')).toBe(READ_ONLY_TEXT);
    }
    expect(sent).toHaveLength(0);
  });

  it('end the view on 401, without a refresh or the client session', async () => {
    const refresh = vi.spyOn(axios, 'post');
    saveStaffView(view());
    status = 401;
    await expect(apiClient.get('/claims')).rejects.toThrow();
    expect(refresh).not.toHaveBeenCalled();
    expect(readStaffView()).toMatchObject({ ended: true, token: '' });
    // Later requests of this tab do not fall back to the client session.
    status = 200;
    const error = await apiClient.get('/claims').catch((e) => e);
    expect(apiErrorMessage(error, 'x')).toBe(ENDED_TEXT);
    expect(sent).toHaveLength(1);
    clientSessionUntouched();
  });

  it('stop at the end time', async () => {
    saveStaffView(view({ expiresAt: new Date(Date.now() - 1).toISOString() }));
    await expect(apiClient.get('/claims')).rejects.toThrow(ENDED_TEXT);
    expect(sent).toHaveLength(0);
  });

  it('are the client’s own everywhere else', async () => {
    await apiClient.post('/claims', {});
    expect(sent[0].headers.Authorization).toBe('Bearer client-access');
  });
});

describe('the stored view', () => {
  it('counts as ended when it cannot be read', () => {
    for (const raw of ['{', 'null', '{}', '"x"']) {
      session.setItem(STAFF_VIEW_KEY, raw);
      expect(readStaffView()?.ended, raw).toBe(true);
    }
    session.removeItem(STAFF_VIEW_KEY);
    expect(readStaffView()).toBeNull();
  });

  it('keeps the way back after it ended', () => {
    saveStaffView(view());
    endStaffView();
    expect(readStaffView()).toMatchObject({
      ended: true,
      token: '',
      returnUrl: view().returnUrl,
    });
  });

  it('follows no other kind of link', () => {
    saveStaffView(view({ returnUrl: 'javascript:alert(1)' }));
    expect(readStaffView()?.returnUrl).toBe('');
  });

  it('is over without a valid end time', () => {
    expect(isOver({ ...view({ expiresAt: 'soon' }), ended: false })).toBe(true);
    expect(isOver({ ...view(), ended: false })).toBe(false);
  });
});

it('shows the pages of this claim only', () => {
  const v = { ...view(), ended: false };
  for (const path of [
    '/account',
    '/account/',
    '/account/payout',
    '/claims',
    `/claims/${CLAIM}`,
  ])
    expect(staffViewShows(v, path), path).toBe(true);
  for (const path of [
    '/',
    '/auth',
    '/claims/new',
    '/claims/other',
    '/accounting',
    '/withdraw-contract',
    '/contact-us',
  ])
    expect(staffViewShows(v, path), path).toBe(false);
});

it('reads the one-time code of the link', () => {
  const code = 'a'.repeat(43);
  expect(codeFromHash(`#code=${code}`)).toBe(code);
  for (const bad of ['', '#', '#code=', '#code=<x>', `#other=${code}`])
    expect(codeFromHash(bad), bad).toBeNull();
});
