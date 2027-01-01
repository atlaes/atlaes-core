import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const page = vi.hoisted(() => ({
  getClaimList: vi.fn(),
  codeForm: vi.fn(() => null),
  user: { id: 'u1' },
  router: { push: () => {} },
}));
vi.mock('next/navigation', () => ({ useRouter: () => page.router }));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: page.user, isLoading: false }),
}));
vi.mock('@/lib/claims-api', () => ({
  claimsApi: { getClaimList: page.getClaimList },
  claimNumber: (id: string) => id,
}));
vi.mock('@/components/claims/FriendCodeForm', () => ({
  FriendCodeForm: page.codeForm,
}));
vi.mock('@/components/claims/ClaimsFrame', () => ({
  ClaimsFrame: (p: { children: React.ReactNode }) => p.children,
}));

import ClaimsPage from './page';

/** As much of a page as React needs to put elements somewhere. */
function fakeElement(tagName: string, ownerDocument: unknown): any {
  const children: any[] = [];
  return {
    nodeType: 1,
    tagName,
    nodeName: tagName,
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument,
    style: {},
    children,
    textContent: '',
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    removeAttribute() {},
    appendChild: (c: any) => (children.push(c), c),
    insertBefore: (c: any) => (children.unshift(c), c),
    removeChild: (c: any) => (children.splice(children.indexOf(c), 1), c),
  };
}
const textOf = (el: any): string =>
  [el.textContent, el.nodeValue, ...(el.children ?? []).map(textOf)]
    .filter(Boolean)
    .join(' ');

let root: Root;
async function open() {
  const document: any = {
    nodeType: 9,
    addEventListener() {},
    removeEventListener() {},
    createTextNode: (nodeValue: string) => ({ nodeType: 3, nodeValue }),
  };
  document.createElement = (tag: string) => fakeElement(tag, document);
  document.createElementNS = (_: string, tag: string) =>
    fakeElement(tag, document);
  vi.stubGlobal('document', document);
  vi.stubGlobal('window', {
    document,
    location: { search: '' },
    addEventListener() {},
    removeEventListener() {},
    HTMLIFrameElement: class {},
  });
  const container = fakeElement('DIV', document);
  await act(async () => {
    root = createRoot(container);
    root.render(React.createElement(ClaimsPage));
  });
  return textOf(container);
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  page.codeForm.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it('does not ask for a friend’s code when the claims cannot be loaded', async () => {
  page.getClaimList.mockRejectedValue(new Error('Claims are not available'));
  expect(await open()).toContain('Claims are not available');
  expect(page.codeForm).not.toHaveBeenCalled();
});

it.each([
  ['no claim yet', [], true],
  ['an order', [{ id: 'c1', status: 'submitted' }], false],
])('asks with %s', async (_, claims, mayAdd) => {
  page.getClaimList.mockResolvedValue({
    claims,
    otherSite: { name: 'CompanyPension', url: 'https://example.com' },
  });
  // Beside the link to the client's claims on the other site.
  expect(await open()).toContain('CompanyPension');
  expect(page.codeForm).toHaveBeenCalled();
  expect((page.codeForm.mock.calls as unknown[][])[0][0]).toEqual({ mayAdd });
});
