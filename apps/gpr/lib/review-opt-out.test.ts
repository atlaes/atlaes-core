import { beforeEach, describe, expect, it, vi } from 'vitest';

const post = vi.fn();
vi.mock('./api', () => ({ apiClient: { post } }));
const { isBadLink, optOutOfReviews, optOutToken } =
  await import('./review-opt-out');

const token = `11111111-2222-4333-8444-555555555555.${'a'.repeat(43)}`;

describe('the link in the review e-mail', () => {
  beforeEach(() => post.mockReset());
  it('takes the signed part and nothing else', () => {
    expect(optOutToken(`#${token}`)).toBe(token);
    for (const bad of ['', '#', '#hello', `#${token}x`])
      expect(optOutToken(bad)).toBeNull();
  });
  it('is recorded by a call of its own', async () => {
    await optOutOfReviews(token);
    expect(post).toHaveBeenCalledWith('/review-opt-out', { token });
  });
  it('tells a wrong link from a passing failure', () => {
    expect(isBadLink({ response: { status: 400 } })).toBe(true);
    expect(isBadLink({ response: { status: 500 } })).toBe(false);
    expect(isBadLink(new Error('offline'))).toBe(false);
  });
});
