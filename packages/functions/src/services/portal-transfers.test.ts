/**
 * "Überweisungen" in the law-firm portal (launch handover ch. 11): what is
 * copied, marked and said. Plain functions of apps/admin.
 */
import { describe, expect, it } from 'vitest';
import {
  portalError,
  needsReload,
  transferSaveError,
} from '../../../../apps/admin/lib/portal/errors';
import {
  amountCopy,
  fmtLongDate,
} from '../../../../apps/admin/lib/portal/format';
import { transferLabel } from '../../../../apps/admin/lib/portal/labels';
import {
  accountHeading,
  accountLabel,
  bankLine,
  dateProblem,
  groupText,
  markAfterCopy,
  maskedAccount,
  methodText,
  oneLine,
  parseEuro,
  previewKind,
  savedText,
  signatureFor,
} from '../../../../apps/admin/lib/portal/transfers';
import {
  ACCOUNT_CHANGED,
  PayoutOnHoldError,
  PayoutQueueError,
} from './payout-queue/errors';

const IBAN = 'DE89 3704 0044 0532 0130 00';
const refused = (status: number, data: object) => ({
  response: { status, data },
});

describe('copying', () => {
  it('gives the bank one line and a plain amount', () => {
    expect(oneLine('Beitragserstattung\n  Lea Sommer   AZ 00001-26 ')).toBe(
      'Beitragserstattung Lea Sommer AZ 00001-26'
    );
    expect(amountCopy(6768.32)).toBe('6768,32');
  });

  it('marks the transfer of the last successful copy only', () => {
    expect(markAfterCopy(null, 'a', true)).toBe('a');
    expect(markAfterCopy('a', 'a', true)).toBe('a');
    expect(markAfterCopy('a', 'b', false)).toBe('a');
    expect(markAfterCopy('a', 'b', true)).toBe('b');
  });
});

describe('texts of a transfer', () => {
  it('names account, bank and type', () => {
    expect(accountLabel(IBAN)).toBe('IBAN');
    expect(accountLabel('000123456789')).toBe('Kontonummer');
    expect(
      accountHeading([{ account: IBAN }, { account: '000123456789' }])
    ).toBe('IBAN / Kontonummer');
    expect(accountHeading([{ account: IBAN }])).toBe('IBAN');
    expect(maskedAccount(IBAN)).toBe('•••• 3000');
    expect(bankLine({ bank: 'Musterbank', transferMethod: 'SEPA' })).toBe(
      'Musterbank · SEPA'
    );
    expect(methodText({ transferMethod: 'SEPA' })).toBe('SEPA · EUR');
    const base = { kind: 'client' as const, part: 1, parts: 1 };
    expect(transferLabel({ ...base, route: 'B', currency: 'USD' })).toBe(
      'FX · Zielwährung USD'
    );
    expect(transferLabel({ ...base, route: 'C' })).toBe('Auszahlung');
    expect(transferLabel({ ...base, route: 'A', parts: 2 })).toBe(
      'Teilzahlung 1 von 2 · Auszahlung'
    );
  });

  it('sums up a group and writes the day out', () => {
    expect(groupText({ mandates: 2, transfers: 4, totalEur: 11392.52 })).toBe(
      '2 Mandate · 4 Überweisungen · 11.392,52 €'
    );
    expect(groupText({ mandates: 1, transfers: 1, totalEur: 1 })).toBe(
      '1 Mandat · 1 Überweisung · 1,00 €'
    );
    expect(fmtLongDate('2026-12-29')).toBe('Dienstag, 29. Dezember 2026');
  });

  it('reads amounts and knows what the page can show', () => {
    expect(parseEuro('15.000')).toBe(15000);
    expect(parseEuro('1.234,56 €')).toBe(1234.56);
    expect(parseEuro('-5')).toBeNull();
    expect(previewKind('Bescheid.PDF')).toBe('pdf');
    expect(previewKind('scan.jpeg')).toBe('image');
    expect(previewKind('scan.heic')).toBeNull();
  });
});

describe('recording', () => {
  it('checks the execution date', () => {
    const at = (day: string) =>
      dateProblem(day, '2026-12-29', '2026-12-17T23:30:00Z');
    expect(at('')).toBe('Bitte geben Sie ein gültiges Ausführungsdatum ein.');
    expect(at('2026-12-30')).toBe(
      'Das Ausführungsdatum darf nicht in der Zukunft liegen.'
    );
    // Signed after midnight in Berlin.
    expect(at('2026-12-17')).toBe(
      'Das Ausführungsdatum darf nicht vor dem 18.12.2026 liegen.'
    );
    expect(at('2026-12-18')).toBeNull();
  });

  it('an instruction signed again does not limit the transfer to ATLAES', () => {
    const signedAt = '2026-12-17T10:00:00Z';
    const at = (kind: 'atlaes' | 'client', instructionVersion: number) =>
      signatureFor({ kind }, { signedAt, instructionVersion });
    expect(at('client', 2)).toBe(signedAt);
    expect(at('atlaes', 1)).toBe(signedAt);
    expect(at('atlaes', 2)).toBeNull();
  });

  it('a changed account sends the person back to the list', () => {
    const text = transferSaveError(refused(409, { error: ACCOUNT_CHANGED }));
    expect(text).toBe(
      'Das Konto wurde geändert. Bitte laden Sie die Ansicht neu und prüfen Sie das neue Konto.'
    );
    expect(needsReload(text)).toBe(true);
  });

  it('says what the server answered', () => {
    expect(savedText({ repeated: false })).toBe('Überweisung erfasst.');
    expect(savedText({ repeated: true })).toBe(
      'Diese Überweisung wurde bereits erfasst.'
    );
    const hold = new PayoutOnHoldError('Neue Bankverbindung.');
    expect(
      transferSaveError(
        refused(409, {
          error: hold.message,
          code: 'on_hold',
          reason: hold.firmReason,
        })
      )
    ).toBe(
      'Überweisung gesperrt. Bitte nicht überweisen. Neue Bankverbindung.'
    );
    const early = new PayoutQueueError(
      'The transfer date is before the client signed the payment instruction (2026-12-17). Enter the date you actually sent it.'
    );
    expect(portalError(refused(409, { error: early.message }), 'x')).toBe(
      'Das Ausführungsdatum darf nicht vor dem 17.12.2026 liegen.'
    );
  });

  it('without a clear answer nobody sends the money again', () => {
    for (const e of [new Error('Network Error'), refused(502, {})]) {
      const text = transferSaveError(e);
      expect(text).toBe(
        'Der Status konnte nicht bestätigt werden. Bitte laden Sie die Übersicht neu und prüfen Sie den Eintrag. Führen Sie die Überweisung nicht erneut aus.'
      );
      expect(needsReload(text)).toBe(true);
    }
  });
});
