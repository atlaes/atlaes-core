import { describe, expect, it } from 'vitest';
import { firmLineText } from './firm-text';
import { MISSING, routeRemark } from './lines';

describe('firmLineText', () => {
  it.each([
    [
      'Additional refund · Fee capped at €2,500',
      'Weitere Erstattung · ATLAES-Gebühr auf 2.500 € begrenzt',
    ],
    ['Incl. €119.5 deregistration service', 'Inkl. 119,50 € Abmeldeservice'],
    [
      'Small refund — annual settlement',
      'Kleine Erstattung – Jahresabrechnung',
    ],
    [
      'Bank address: 1 Example Road, 600001 Chennai, IN',
      'Bankanschrift: 1 Example Road, 600001 Chennai, IN',
    ],
    [
      'Invoice set to paid (Lexoffice)',
      'Rechnung als bezahlt markiert (Lexoffice)',
    ],
    ['SummitFX collection account', 'SummitFX-Sammelkonto'],
  ])('%s', (en, de) => {
    expect(firmLineText(en)).toBe(de);
  });

  it('translates every generated route remark and placeholder, without route numbers', () => {
    for (const r of ['A', 'B', 'C'] as const) {
      const de = firmLineText(routeRemark(r, 'USD'))!;
      expect(de).toContain('USD');
      expect(de).not.toMatch(/route|account/i);
    }
    for (const en of Object.values(MISSING))
      expect(firmLineText(en)).not.toBe(en);
  });

  it('leaves names, references and typed notes alone', () => {
    for (const t of [
      'Anita Sharma',
      'Beitragserstattung Anita Sharma 1/2',
      'Bitte heute',
    ])
      expect(firmLineText(t)).toBe(t);
    expect(firmLineText(null)).toBeNull();
  });
});
