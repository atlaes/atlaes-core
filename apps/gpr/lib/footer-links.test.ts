/**
 * Every footer link must be a real link. `SmartLink` renders plain text for
 * a target that is not registered as live, so a missing registry entry
 * silently removes the link (this happened to "Withdraw from contract
 * here", which has to stay reachable from every public page).
 */
import { describe, expect, it } from 'vitest';
import * as site from '@/content/site';
import { isLiveHref } from '@/content/registries/links';

type FooterLink = { label: string; href: string };

const footerLists = Object.entries(site).filter(
  ([name, value]) =>
    name.startsWith('FOOTER_') &&
    Array.isArray(value) &&
    value.every(
      (v) => v && typeof v === 'object' && 'href' in v && 'label' in v
    )
) as [string, FooterLink[]][];

describe('footer links', () => {
  it('finds the footer link lists', () => {
    expect(footerLists.map(([name]) => name)).toContain('FOOTER_LEGAL');
  });

  it.each(footerLists)('%s: every target is live', (_name, links) => {
    const dark = links.filter((l) => !isLiveHref(l.href)).map((l) => l.href);
    expect(dark).toEqual([]);
  });

  it('keeps the withdrawal link in the legal column', () => {
    const legal = footerLists.find(([name]) => name === 'FOOTER_LEGAL');
    expect(legal?.[1].map((l) => l.href)).toContain('/withdraw-contract');
  });
});
