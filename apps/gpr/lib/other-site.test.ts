import { describe, expect, it } from 'vitest';
import { linkParts, otherSiteOf } from './other-site';

const site = {
  name: 'CompanyPension',
  url: 'https://companypension.de',
  withdrawal: 'Withdraw there: https://companypension.de/withdraw-contract',
};

describe('the other service of the account', () => {
  it('is taken from the claims list, or left out', () => {
    expect(otherSiteOf(site)).toEqual(site);
    // A server without the field, or anything that is no web address.
    expect(otherSiteOf(undefined)).toBeNull();
    expect(otherSiteOf(null)).toBeNull();
    expect(otherSiteOf({ ...site, url: 'javascript:alert(1)' })).toBeNull();
  });

  it('makes the address in the text a link', () => {
    expect(linkParts(site.withdrawal)).toEqual([
      { text: 'Withdraw there: ' },
      {
        text: 'https://companypension.de/withdraw-contract',
        href: 'https://companypension.de/withdraw-contract',
      },
    ]);
    expect(linkParts('No link.')).toEqual([{ text: 'No link.' }]);
  });
});
