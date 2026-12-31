import { describe, expect, it } from 'vitest';
import { renderTemplate } from '../client-updates/templates';
import {
  NO_NEXT_UPDATE,
  SENT_FROM_FILE,
} from '../client-updates/emails/forwarded';
import { allFromClient, documentsPhrase, labelProblem } from './rules';

describe('what the client reads', () => {
  it('names each kind once, with the number of files', () => {
    expect(
      documentsPhrase([
        'V0800 form',
        'V0805 form',
        'V0805 form ',
        'birth certificate',
        'Birth certificate',
        'birth certificate',
      ])
    ).toBe('V0800 form, V0805 form (2 files) and birth certificate (3 files)');
    expect(documentsPhrase(['passport copy'])).toBe('passport copy');
    expect(documentsPhrase(['a', 'b'])).toBe('a and b');
  });

  it('refuses names that would block the e-mail', () => {
    expect(labelProblem('passport copy')).toBeNull();
    for (const bad of [
      ' ',
      'passport [copy]',
      '{{name}}',
      'IMG_1.JPG',
      'x'.repeat(121),
    ])
      expect(labelProblem(bad), bad).not.toBeNull();
  });

  it('thanks the client only for what they sent', () => {
    expect(
      allFromClient([{ source: 'client_file' }, { source: 'answer' }])
    ).toBe(true);
    expect(
      allFromClient([{ source: 'client_file' }, { source: 'upload' }])
    ).toBe(false);
  });
});

describe('E3', () => {
  const mail = (over: Record<string, string> = {}) =>
    renderTemplate({
      template: 'E3',
      accountUrl: 'https://example.com/account',
      customerTaskOpen: false,
      variables: {
        firstName: 'Mei',
        documents: 'passport copy',
        pensionOffice: 'DRV Nord',
        date: '4 January 2027',
        customerUpdateDate: '18 January 2027',
        caseManagerSignature: 'Team',
        ...over,
      },
    });

  it('keeps the approved text', () => {
    const { body, unresolved } = mail();
    expect(unresolved).toEqual([]);
    expect(body).toContain(
      'Thank you for sending passport copy. We forwarded them to DRV Nord on 4 January 2027.'
    );
    expect(body).toContain('due by 18 January 2027');
  });

  it('does not thank for documents from the file', () => {
    const { body } = mail({ [SENT_FROM_FILE]: 'true' });
    expect(body).not.toContain('Thank you for sending');
    expect(body).toContain('to DRV Nord on 4 January 2027: passport copy.');
  });

  it('promises no update where none will come', () => {
    const { body, unresolved } = mail({
      [NO_NEXT_UPDATE]: 'true',
      customerUpdateDate: '',
    });
    expect(unresolved).toEqual([]);
    expect(body).not.toContain('next update');
  });
});
