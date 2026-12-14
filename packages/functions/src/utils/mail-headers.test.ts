import { describe, expect, it } from 'vitest';
import { encodeHeader, mailbox } from './mail-headers';

describe('encodeHeader', () => {
  it('leaves printable ASCII alone', () => {
    expect(encodeHeader('Germany Pension Refund')).toBe(
      'Germany Pension Refund'
    );
  });

  it('RFC 2047 encodes non-ASCII text', () => {
    const enc = encodeHeader('Johannes Kühn');
    expect(enc).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
    const b64 = enc.slice('=?UTF-8?B?'.length, -2);
    expect(Buffer.from(b64, 'base64').toString('utf8')).toBe('Johannes Kühn');
  });
});

describe('mailbox', () => {
  it('keeps a plain name unquoted', () => {
    expect(mailbox('CompanyPension', 'noreply@x.de')).toBe(
      'CompanyPension <noreply@x.de>'
    );
  });

  it('quotes an ASCII name with specials', () => {
    expect(mailbox('Anna | GPR', 'a@x.de')).toBe('"Anna | GPR" <a@x.de>');
  });

  it('encodes the default leads sender and the em-dash client-update name', () => {
    for (const name of [
      'Johannes Kühn | Germany Pension Refund',
      'Anna — Germany Pension Refund',
    ]) {
      const source = mailbox(name, 'a@x.de');
      // SES Source must be pure ASCII
      // eslint-disable-next-line no-control-regex
      expect(source).toMatch(/^[\x00-\x7f]*$/);
      expect(source.endsWith(' <a@x.de>')).toBe(true);
    }
  });
});
