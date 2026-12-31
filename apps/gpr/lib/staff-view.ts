/**
 * "View as customer": a staff member looks at one client's account,
 * read-only (backend: middleware/customer-view.ts, which enforces it).
 *
 * The access lives in sessionStorage, so in this tab only, and never where
 * a client session is kept (localStorage `accessToken`/`refreshToken`).
 * When the view is over the entry stays, marked as ended: a client session
 * that this browser also holds must not take over the tab unnoticed.
 */

export const STAFF_VIEW_KEY = 'gpr.staffView';
/** Fired on this window when the stored view changes. */
export const STAFF_VIEW_EVENT = 'gpr-staff-view';

export interface StaffView {
  token: string;
  expiresAt: string;
  claimId: string;
  startPath: string;
  /** The case in the admin app. */
  returnUrl: string;
  accountShowsOtherClaim: boolean;
  ended: boolean;
}

export const READ_ONLY_TEXT =
  'You are looking at this account as staff. Nothing can be changed or sent from here.';
export const ENDED_TEXT =
  'This staff view has ended. Please start it again from the case.';

export class StaffViewError extends Error {}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function tabStore(): Store | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

const isHttp = (url: unknown): url is string =>
  typeof url === 'string' && /^https?:\/\//.test(url);

export function readStaffView(
  store: Store | null = tabStore()
): StaffView | null {
  let raw: string | null | undefined;
  try {
    raw = store?.getItem(STAFF_VIEW_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  // Unreadable still means "this is a staff tab", so it counts as ended.
  let v: Partial<StaffView> = {};
  try {
    v = (JSON.parse(raw) as Partial<StaffView> | null) ?? {};
  } catch {
    /* ended */
  }
  return {
    token: typeof v.token === 'string' ? v.token : '',
    expiresAt: typeof v.expiresAt === 'string' ? v.expiresAt : '',
    claimId: typeof v.claimId === 'string' ? v.claimId : '',
    startPath: typeof v.startPath === 'string' ? v.startPath : '/account',
    returnUrl: isHttp(v.returnUrl) ? v.returnUrl : '',
    accountShowsOtherClaim: v.accountShowsOtherClaim === true,
    ended: v.ended === true || !v.token,
  };
}

function announce(): void {
  if (typeof window !== 'undefined')
    window.dispatchEvent(new Event(STAFF_VIEW_EVENT));
}

/** Throws when the tab cannot store it; the view then does not start. */
export function saveStaffView(
  view: Omit<StaffView, 'ended'>,
  store: Store | null = tabStore()
): void {
  if (!store) throw new StaffViewError('This browser blocks session storage.');
  store.setItem(STAFF_VIEW_KEY, JSON.stringify({ ...view, ended: false }));
  announce();
}

/** Over: the access goes, the mark stays. */
export function endStaffView(store: Store | null = tabStore()): void {
  const view = readStaffView(store);
  if (!view) return;
  store?.setItem(
    STAFF_VIEW_KEY,
    JSON.stringify({ ...view, token: '', ended: true })
  );
  announce();
}

export const isOver = (view: StaffView, now = Date.now()): boolean =>
  view.ended || !(Date.parse(view.expiresAt) > now);

const stripSlash = (path: string) => path.replace(/(.)\/+$/, '$1');

/** The pages of this claim; any other page is not shown in the view. */
export function staffViewShows(view: StaffView, pathname: string): boolean {
  const path = stripSlash(pathname);
  return (
    path === '/staff-view' ||
    path === '/account' ||
    path.startsWith('/account/') ||
    path === '/claims' ||
    path === `/claims/${view.claimId}`
  );
}

/**
 * The Authorization value of a request made in a staff tab. Refuses writes
 * here already, so no form waits for the server to say no.
 */
export function staffViewAuthorization(
  view: StaffView,
  method: string | undefined,
  now = Date.now()
): string {
  if (isOver(view, now)) throw new StaffViewError(ENDED_TEXT);
  if ((method ?? 'get').toLowerCase() !== 'get')
    throw new StaffViewError(READ_ONLY_TEXT);
  return `Bearer ${view.token}`;
}

/** The one-time code in `#code=…` of the link from the admin app. */
export function codeFromHash(hash: string): string | null {
  const code = new URLSearchParams(hash.replace(/^#/, '')).get('code');
  return code && /^[\w-]{20,100}$/.test(code) ? code : null;
}
