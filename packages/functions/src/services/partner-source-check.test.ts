import { describe, expect, it } from 'vitest';
import { checkSourceList } from './partner-source-check';

describe('check of the old source list', () => {
  it('compares each row with the rules of today', () => {
    const list = checkSourceList(
      [
        'Raw source;Medium;Entry path;Referring domain;Partner;Placement',
        'creet;;;;Creet;',
        ';;/Simple_Germany;;Simple Germany;',
        'creet;;;;Phoebe;',
        ';;;www.iamexpat.de;iamexpat;',
        'google;cpc;;;none;',
        'creet;;;;Some Blog;',
        ';;;;Creet;',
        'creet;;;;;',
        ';;;;;',
        'creet;;;;Creet;somewhere-else',
        'testform;;;;Test;',
      ].join('\n')
    );
    expect(list.columns).toEqual({
      utmSource: 'Raw source',
      utmMedium: 'Medium',
      entryPath: 'Entry path',
      referrer: 'Referring domain',
      partner: 'Partner',
      placement: 'Placement',
    });
    expect(list.rows.map((r) => [r.row, r.result])).toEqual([
      [2, 'match'],
      [3, 'match'],
      [4, 'differs'],
      [5, 'match'],
      [6, 'match'],
      [7, 'undecidable'],
      [8, 'undecidable'],
      [9, 'undecidable'],
      [11, 'differs'],
      [12, 'match'],
    ]);
    expect(list.rows[3]).toMatchObject({
      websiteOnly: true,
      matchedBy: 'referrer_domain',
    });
    expect(list.rows[8].notes).toEqual(['Right partner, other placement']);
    expect(list.counts).toEqual({
      total: 10,
      match: 5,
      differs: 2,
      undecidable: 3,
      websiteOnly: 1,
    });
  });

  it('reads whole addresses', () => {
    const { rows } = checkSourceList(
      'Partner,URL\nCreet,https://www.germanypensionrefund.com/?utm_source=creet&utm_medium=blog\n'
    );
    expect(rows[0]).toMatchObject({ result: 'match', matchedBy: 'utm_source' });
  });

  it('says which columns are missing and which it found', () => {
    expect(() => checkSourceList('Name,Clicks\nA,1\n')).toThrow(
      /needs a column "Partner".*Found: Name, Clicks\./
    );
    expect(() => checkSourceList('Partner,Note\nCreet,x\n')).toThrow(
      /at least one of/
    );
    expect(() => checkSourceList('')).toThrow(/Found: nothing/);
    expect(() => checkSourceList('Partner,Source\n')).toThrow(/no rows/);
  });
});
