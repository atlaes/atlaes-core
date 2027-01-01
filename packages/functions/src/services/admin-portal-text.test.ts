/**
 * Plain functions of the German law-firm portal (apps/admin has no test
 * run of its own): formats in Berlin time, card states, error messages.
 */
import { describe, expect, it } from 'vitest';
import {
  CORRECTION_TEXTS_VERSION,
  DATA_CHECK,
  DATA_CORRECTED,
} from '../../../../apps/admin/lib/portal/correction-texts';
import {
  caseState,
  referenceChanged,
  type CaseStateInput,
} from '../../../../apps/admin/lib/portal/case-state';
import { documentLang } from '../../../../apps/admin/lib/portal/document-lang';
import {
  CHANGED,
  missingDataAction,
  needsReload,
  portalError,
  signInLinkError,
  transferSaveError,
  twoFactorError,
  downloadStopText,
} from '../../../../apps/admin/lib/portal/errors';
import { A1002_RAN_OUT } from './a1002-watch';
import { PACK_OUT_OF_DATE } from './document-signing/pack-current';
import {
  amountCopy,
  count,
  euro,
  fmtBytes,
  fmtDate,
  fmtDateAtTime,
  fmtDateTime,
  newCodeIn,
  parseDotted,
  todayBerlin,
} from '../../../../apps/admin/lib/portal/format';
import {
  documentLabel,
  missingDataText,
  transferHelp,
  transferLabel,
} from '../../../../apps/admin/lib/portal/labels';
import {
  AKTENZEICHEN_PROBLEM_TEXT,
  refusePostingBefore,
  type AktenzeichenProblem,
} from './law-firm-rules';
import { PayoutOnHoldError } from './payout-queue';

describe('portal formats', () => {
  it('shows Berlin time in winter and in summer', () => {
    expect(fmtDateTime('2026-12-29T13:05:00Z')).toBe('29.12.2026, 14:05 Uhr');
    expect(fmtDateTime('2026-07-01T12:05:00Z')).toBe('01.07.2026, 14:05 Uhr');
    expect(fmtDateAtTime('2026-12-29T13:05:00Z')).toBe(
      '29.12.2026 um 14:05 Uhr'
    );
  });

  it('follows both clock changes', () => {
    // 29 Mar 2026: 01:59 CET → 03:00 CEST
    expect(fmtDateTime('2026-03-29T00:59:00Z')).toBe('29.03.2026, 01:59 Uhr');
    expect(fmtDateTime('2026-03-29T01:00:00Z')).toBe('29.03.2026, 03:00 Uhr');
    // 25 Oct 2026: 02:59 CEST → 02:00 CET
    expect(fmtDateTime('2026-10-25T00:59:00Z')).toBe('25.10.2026, 02:59 Uhr');
    expect(fmtDateTime('2026-10-25T01:00:00Z')).toBe('25.10.2026, 02:00 Uhr');
  });

  it('uses the Berlin day around midnight and prints midnight as 00:00', () => {
    expect(fmtDate('2026-12-31T23:30:00Z')).toBe('01.01.2027');
    expect(fmtDateTime('2026-12-31T23:00:00Z')).toBe('01.01.2027, 00:00 Uhr');
    expect(todayBerlin(new Date('2026-12-31T22:59:00Z'))).toBe('2026-12-31');
    expect(todayBerlin(new Date('2026-06-30T22:00:00Z'))).toBe('2026-07-01');
  });

  it('never moves a date without a time', () => {
    expect(fmtDate('2026-09-01')).toBe('01.09.2026');
    expect(fmtDate(null)).toBe('—');
    expect(fmtDateTime('nonsense')).toBe('—');
  });

  it('reads TT.MM.JJJJ and refuses dates that do not exist', () => {
    expect(parseDotted('1.9.2026')).toBe('2026-09-01');
    expect(parseDotted('29.02.2028')).toBe('2028-02-29');
    for (const bad of [
      '31.02.2026',
      '29.02.2026',
      '2026-09-01',
      '1.13.2026',
      '',
    ])
      expect(parseDotted(bad)).toBeNull();
  });

  it('counts down to the next code in seconds', () => {
    expect(newCodeIn(30_000)).toBe('Neuer Code in 30 Sekunden');
    expect(newCodeIn(400)).toBe('Neuer Code in 1 Sekunde');
  });

  it('writes amounts the German way and copies them without dots', () => {
    expect(euro(6768.32)).toBe('6.768,32 €');
    expect(euro(50000)).toBe('50.000,00 €');
    expect(amountCopy(6768.32)).toBe('6768,32');
    expect(amountCopy(1234567.5)).toBe('1234567,50');
    expect(count(1, 'Mandat', 'Mandate')).toBe('1 Mandat');
    expect(count(0, 'Mandat', 'Mandate')).toBe('0 Mandate');
    expect(fmtBytes(1.4 * 1024 * 1024)).toBe('1,4 MB');
  });
});

describe('case card state', () => {
  const c = (x: Partial<CaseStateInput> = {}): CaseStateInput => ({
    lawFirmRef: null,
    ...x,
  });
  const down = { downloadedAt: '2026-12-01T10:00:00Z', packFrozen: true };

  it('walks from the Aktenzeichen to the posting', () => {
    expect(caseState(c()).label).toBe('Aktenzeichen eintragen');
    expect(caseState(c({ lawFirmRef: '00001-26' })).label).toBe(
      'Bereit zum Download'
    );
    expect(caseState(c({ lawFirmRef: '00001-26', ...down })).label).toBe(
      'Versand ausstehend'
    );
    expect(
      caseState(
        c({
          lawFirmRef: '00001-26',
          ...down,
          firmSubmittedAt: '2026-12-03',
          availableUntil: '2026-12-05T10:00:00Z',
        })
      )
    ).toMatchObject({
      label: 'Versandt am 03.12.2026',
      detail: 'Verfügbar bis 05.12.2026, 11:00 Uhr',
    });
  });

  it('asks for a new download after the pack was replaced', () => {
    const changed = c({ lawFirmRef: 'KC 7/26', ...down, packFrozen: false });
    expect(caseState(changed).label).toBe('Bereit zum Download');
    const ev = (event: string, createdAt: string) => ({ event, createdAt });
    const got = ev('downloaded', '2026-12-01T10:00:00Z');
    const before = ev('reference_set', '2026-12-01T09:00:00Z');
    const after = ev('reference_set', '2026-12-02T09:00:00Z');
    expect(referenceChanged(changed, [after, got, before])).toBe(true);
    // Replaced because ATLAES corrected something, not for the reference.
    expect(referenceChanged(changed, [got, before])).toBe(false);
    expect(
      referenceChanged(c({ lawFirmRef: 'x', ...down }), [after, got])
    ).toBe(false);
  });

  it('puts a stop before every other state until the posting is recorded', () => {
    const blocked = { text: 'x', reason: 'Widerruf des Auftrags' };
    for (const base of [
      {},
      { lawFirmRef: 'a' },
      { lawFirmRef: 'a', ...down },
    ]) {
      expect(caseState(c({ ...base, blocked }))).toMatchObject({
        kind: 'stopped',
        label: 'Versand gesperrt',
        detail:
          'Bitte versenden Sie diesen Antrag nicht. Widerruf des Auftrags.',
      });
      expect(caseState(c({ ...base, onHold: true })).kind).toBe('stopped');
    }
    expect(
      caseState(c({ onHold: true, firmSubmittedAt: '2026-12-03' })).kind
    ).toBe('posted');
  });

  it('a stop after the download uses the handover text (chapter 11)', () => {
    expect(DATA_CHECK).toBe(
      'Bitte versenden Sie den Antrag vorerst nicht. Wir prüfen die Mandantendaten. Falls Sie den Antrag bereits versandt haben, teilen Sie ATLAES bitte das Versanddatum mit.'
    );
  });

  it('a corrected case uses the handover text; a new text needs a version', () => {
    expect(CORRECTION_TEXTS_VERSION).toBe('gpr-portal-correction-2026-12-31');
    expect(DATA_CORRECTED).toBe(
      'Die Mandantendaten wurden korrigiert. Bitte gleichen Sie die Angaben mit Ihrer Kanzleisoftware ab. Laden Sie die Antragsunterlagen erneut herunter und verwenden Sie nur die neue Fassung.'
    );
  });
});

describe('portal errors', () => {
  const api = (status: number, data: object = {}) => ({
    message: 'Request failed with status code ' + status,
    response: { status, data },
  });
  const FALLBACK = 'Rückfalltext';

  it('never shows the text of the server', () => {
    expect(
      portalError(api(500, { error: 'relation "x" does not exist' }), FALLBACK)
    ).toBe(FALLBACK);
    expect(portalError(new Error('Network Error'), FALLBACK)).toBe(FALLBACK);
    expect(portalError(null, FALLBACK)).toBe(FALLBACK);
  });

  it('tells sign-in, rights and network apart', () => {
    expect(portalError(api(401), FALLBACK)).toMatch(/^Ihre Sitzung/);
    expect(portalError(api(403), FALLBACK)).toMatch(/^Sie haben keinen/);
    expect(portalError(api(403, { code: 'ip_not_allowed' }), FALLBACK)).toMatch(
      /freigegebenen Netzwerk/
    );
    expect(portalError(api(429), FALLBACK)).toMatch(/^Zu viele/);
  });

  it('translates the answers it knows', () => {
    const say = (error: string) => portalError(api(400, { error }), FALLBACK);
    expect(
      say(
        'Invalid event: the submission date 2026-12-03 is already recorded; ask ATLAES if it is wrong'
      )
    ).toContain('Das Versanddatum 03.12.2026 ist bereits gespeichert.');
    expect(
      say('Invalid event: the submission date cannot be in the future')
    ).toBe('Das Versanddatum darf nicht in der Zukunft liegen.');
    expect(() =>
      refusePostingBefore('2026-11-30', [new Date('2026-12-01T10:00:00Z')])
    ).toThrow(/released on 2026-12-01/);
    expect(
      say(
        'Invalid event: the submission date is not a valid date: the case was released on 2026-12-01'
      )
    ).toBe('Bitte geben Sie ein gültiges Versanddatum ein.');
    expect(say(new PayoutOnHoldError().message)).toMatch(
      /^Überweisung gesperrt\. Bitte nicht überweisen\./
    );
    expect(
      say(
        'This transfer is over the daily limit for 2026-12-03: EUR 1250.50 left.'
      )
    ).toBe(
      'Das Tageslimit für den 03.12.2026 reicht nicht aus. Es verbleiben 1.250,50 €.'
    );
    const az = (p: AktenzeichenProblem) =>
      say(`Invalid reference: ${AKTENZEICHEN_PROBLEM_TEXT[p]}`);
    expect(az('blank')).toBe('Bitte geben Sie ein Aktenzeichen ein.');
    expect(az('too_long')).toBe(
      'Das Aktenzeichen darf höchstens 100 Zeichen lang sein.'
    );
    expect(az('characters')).toMatch(/nicht gedruckt werden können/);
  });

  it('names the number, not the posting date, on a stopped case', () => {
    for (const why of [
      'ATLAES has put this case on hold',
      'this case has ended',
    ]) {
      const text = portalError(
        api(400, {
          error: `Invalid reference: ${why}, so the Aktenzeichen cannot be changed; please contact ATLAES`,
        }),
        FALLBACK
      );
      expect(text).toContain('Das Aktenzeichen kann nicht geändert werden.');
      expect(text).not.toContain('Versanddatum');
    }
  });

  it('tells the firm not to send an application with an old A1002', () => {
    const error = `Invalid download: ${A1002_RAN_OUT}`;
    const text = portalError(api(400, { error }), FALLBACK);
    expect(text).toMatch(/A1002 ist zu alt.*versenden Sie diesen Antrag nicht/);
    expect(downloadStopText(A1002_RAN_OUT)).toBe(text);
    expect(downloadStopText('anything else')).not.toMatch(/A1002/);
  });

  it('tells the firm to wait while an out-of-date pack is replaced', () => {
    const error = `Invalid download: ${PACK_OUT_OF_DATE}`;
    expect(portalError(api(400, { error }), FALLBACK)).toBe(DATA_CHECK);
    expect(downloadStopText(PACK_OUT_OF_DATE)).toBe(DATA_CHECK);
  });

  it('says that ATLAES knows only when the server says so', () => {
    const say = (tail: string) =>
      portalError(
        api(400, {
          error: `Invalid download: case data incomplete for the DRV pack (sex)${tail}`,
        }),
        FALLBACK
      );
    expect(say('; ATLAES has been informed')).toMatch(
      /ATLAES wurde informiert\.$/
    );
    expect(say('')).toMatch(/Bitte wenden Sie sich an ATLAES\.$/);
    expect(missingDataAction(undefined)).toBe(
      'Bitte wenden Sie sich an ATLAES.'
    );
  });

  it('keeps the two transfer conflicts apart; both offer "Neu laden"', () => {
    const say = (error: string) => portalError(api(409, { error }), FALLBACK);
    const changed = say(
      'This transfer has changed since you opened the page. Check the amount in the refreshed queue before you record it.'
    );
    const partSent = say(
      'Part of this payout has already been sent. Refresh the page.'
    );
    expect(changed).toMatch(/^Die Zahlungsanweisung wurde geändert/);
    expect(partSent).toBe(CHANGED);
    for (const t of [changed, partSent, transferSaveError(new Error('x'))])
      expect(needsReload(t)).toBe(true);
    expect(needsReload(FALLBACK)).toBe(false);
    expect(needsReload(null)).toBe(false);
  });

  it('a failed connection is not an expired link', () => {
    for (const status of [undefined, 500, 503])
      expect(signInLinkError(status)).toEqual({
        text: 'Der Anmeldelink konnte nicht geprüft werden. Bitte versuchen Sie es erneut.',
        retry: true,
      });
    expect(signInLinkError(429).retry).toBe(true);
    for (const status of [400, 401])
      expect(signInLinkError(status)).toMatchObject({ retry: false });
    expect(signInLinkError(401).text).toContain('abgelaufen');
  });

  it('warns against sending twice when the outcome is unknown', () => {
    for (const e of [new Error('timeout'), api(500), api(503)])
      expect(transferSaveError(e)).toMatch(/nicht erneut aus\.$/);
    expect(
      transferSaveError(api(409, { error: 'Record the earlier part first.' }))
    ).toBe('Bitte erfassen Sie zuerst die frühere Teilzahlung.');
  });

  it('second factor', () => {
    expect(twoFactorError({ code: 'invalid_code', attemptsLeft: 1 })).toBe(
      'Der Code ist ungültig oder abgelaufen. Noch 1 Versuch.'
    );
    expect(twoFactorError({ code: 'invalid_code' })).toBe(
      'Der Code ist ungültig oder abgelaufen.'
    );
    expect(twoFactorError({ code: 'challenge_invalid' })).toMatch(/abgelaufen/);
    expect(twoFactorError(new Error('boom'))).not.toContain('boom');
  });
});

describe('document language', () => {
  it('is German on every portal page, before the sign-in too', () => {
    for (const path of [
      '/portal',
      '/portal/claims/1',
      '/auth/portal-sign-in',
      '/auth/portal-sign-in/',
    ])
      expect(documentLang(path, null)).toBe('de');
    expect(documentLang('/auth/magic-link', '/portal')).toBe('de');
    expect(documentLang('/auth/magic-link', '/portal/claims/1')).toBe('de');
  });

  it('stays English for the staff admin', () => {
    for (const path of ['/', '/claims', '/portalx', '/auth/magic-link'])
      expect(documentLang(path, null)).toBe('en');
    expect(documentLang('/auth/magic-link', '/claims')).toBe('en');
    expect(documentLang('/auth/magic-link', '/portalx')).toBe('en');
    expect(documentLang('/claims', '/portal')).toBe('en');
  });
});

describe('portal labels', () => {
  it('names the documents and keeps the form codes', () => {
    expect(documentLabel({ key: 'cover', label: 'Anschreiben' })).toBe(
      'Anschreiben mit Aktenzeichen'
    );
    expect(
      documentLabel({ key: 'a1310', label: 'A1310 Zahlungserklärung' })
    ).toBe('A1310 Zahlungserklärung');
  });

  it('names missing data once and never in English', () => {
    expect(
      missingDataText([
        'insurance number (VSNR)',
        'insurance number (VSNR) in the format 12345678A123',
        'current postal code',
        'something new',
      ])
    ).toBe('Versicherungsnummer, PLZ, weitere Angaben');
  });

  it('describes a transfer and what saving it does', () => {
    const line = { kind: 'client' as const, route: 'A', part: 1, parts: 1 };
    expect(transferLabel(line)).toBe('Auszahlung');
    expect(transferLabel({ ...line, route: 'B', parts: 2 })).toBe(
      'Teilzahlung 1 von 2 · Auszahlung · FX'
    );
    expect(transferHelp(line, 'Asha Muster')).toContain(
      'Asha Muster erhält den Link per E-Mail.'
    );
    expect(transferHelp({ ...line, parts: 2 }, 'A')).toMatch(
      /^Diese Teilzahlung/
    );
    expect(transferHelp({ ...line, route: 'B' }, 'A')).toContain('Sammelkonto');
    expect(transferHelp({ ...line, kind: 'atlaes' }, 'A')).toContain('ATLAES');
  });
});
