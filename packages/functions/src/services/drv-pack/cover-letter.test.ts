import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import {
  buildCoverLetterPlan,
  COVER,
  clientNameLastFirst,
  formatGermanDateLong,
  renderCoverLetter,
  type CoverLetterInput,
} from './cover-letter';
import { A4 } from '../claim-pdf/constants';

const base: CoverLetterInput = {
  recipient: {
    carrierName: 'Deutsche Rentenversicherung Bund',
    mailingAddress: ['Abt. Internationales', '10704 Berlin'],
    email: 'drv@drv-bund.de',
  },
  ourRef: '06152-26',
  date: new Date(2026, 8, 21),
  client: { lastName: 'Sharma', firstName: 'Priya' },
  vsnr: '65 120390 S 512',
  anlagen: [
    'Zahlungserklärung (A1310)',
    'Lebensbescheinigung',
    'Rückantwort',
    'Kopie des Reisepasses',
    'eine auf uns lautende Vollmacht',
  ],
};

async function fonts() {
  const doc = await PDFDocument.create();
  return {
    font: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
  };
}

const texts = (ops: ReturnType<typeof buildCoverLetterPlan>) =>
  ops.filter((o) => o.kind === 'text').map((o) => (o as { text: string }).text);

describe('cover letter plan', () => {
  it('renders template A with address window, reference block and Anlagen', async () => {
    const { font, bold } = await fonts();
    const t = texts(buildCoverLetterPlan(base, font, bold));
    expect(t).toContain('Deutsche Rentenversicherung Bund');
    expect(t).toContain('Abt. Internationales');
    expect(t).toContain('vorab per E-Mail an drv@drv-bund.de');
    expect(t).not.toContain('Per beA');
    expect(t).toContain('Unser Zeichen: 06152-26');
    expect(t).toContain('Berlin, den 21.09.2026');
    expect(t.some((s) => s.includes('Sharma, Priya'))).toBe(true);
    expect(t.some((s) => s.includes('65 120390 S 512'))).toBe(true);
    for (const a of base.anlagen) expect(t).toContain(`•  ${a}`);
    // neutral phrasing: no gendered tokens
    expect(t.join(' ')).not.toMatch(/Herrn|Frau |Mandanten|Mandantin/);
    expect(t.some((s) => s.startsWith('Verbindungsstelle'))).toBe(false);
  });

  it('renders template A-VS additions for a liaison office', async () => {
    const { font, bold } = await fonts();
    const t = texts(
      buildCoverLetterPlan(
        {
          ...base,
          recipient: {
            carrierName: 'Deutsche Rentenversicherung Oldenburg-Bremen',
            mailingAddress: ['26119 Oldenburg'],
            email: 'info@drv-oldenburg-bremen.de',
            beA: true,
            verbindungsstelleCountryDe: 'Australien',
          },
        },
        font,
        bold
      )
    );
    expect(t).toContain('Verbindungsstelle Australien');
    expect(t).toContain('Per beA');
    expect(t).toContain('Vertrag: AUSTRALIEN');
    expect(t).toContain('Verbindungsstelle: AUSTRALIEN');
  });

  it('identifies the client by date of birth when the VSNR is unknown', async () => {
    const { font, bold } = await fonts();
    const t = texts(
      buildCoverLetterPlan(
        { ...base, vsnr: '', dateOfBirth: '12.03.1990' },
        font,
        bold
      )
    );
    expect(t).toContain('Versicherungsnr.: nicht bekannt, geb. 12.03.1990');
    const body = t.join(' ');
    expect(body).toContain('Sharma, Priya, geboren am 12.03.1990, an.');
    expect(body).toContain('Versicherungsnummer liegt unserer');
    expect(body).not.toMatch(/Versicherungsnr\. ,/);
  });

  const digits = '1234567890';
  it.each([
    ['23 characters', '2026/0815-KC-ABCDEF-123'],
    ['30 capitals', 'W'.repeat(30)],
    ['30 with spaces', 'KC 2026 0815 ABCDEFGHI 1234 XY'],
    ['100 digits', digits.repeat(10)],
    ['100 capitals', 'W'.repeat(100)],
    ['100 with spaces', 'ABCD 1234 '.repeat(10).trim() + 'X'],
  ])(
    'prints the full Aktenzeichen inside the margins: %s',
    async (_n, ourRef) => {
      const { font, bold } = await fonts();
      for (const vs of [false, true]) {
        const ops = buildCoverLetterPlan(
          {
            ...base,
            ourRef,
            recipient: vs
              ? {
                  ...base.recipient,
                  beA: true,
                  verbindungsstelleCountryDe: 'Australien',
                }
              : base.recipient,
          },
          font,
          bold
        ).flatMap((o) => (o.kind === 'text' ? [o] : []));
        const block = ops.filter((o) => o.x === COVER.refColumnX);
        // The bold lines name the liaison office.
        for (const o of block.filter((b) => !b.bold))
          expect(
            o.x + font.widthOfTextAtSize(o.text, o.size)
          ).toBeLessThanOrEqual(A4.width - COVER.marginRight + 0.01);
        const bare = (s: string) => s.replace(/\s+/g, '');
        expect(bare(block.map((o) => o.text).join(''))).toContain(bare(ourRef));
        // The block ends above the subject line, on lines of its own.
        const tops = block.map((o) => o.yTop);
        expect(new Set(tops).size).toBe(tops.length);
        expect(Math.max(...tops) + 11).toBeLessThan(COVER.subjectTop);
      }
    }
  );

  it('keeps every op inside the A4 page', async () => {
    const { font, bold } = await fonts();
    for (const op of buildCoverLetterPlan(base, font, bold)) {
      expect(op.x).toBeGreaterThanOrEqual(0);
      expect(op.yTop).toBeGreaterThanOrEqual(0);
      expect(op.yTop).toBeLessThan(841.89);
    }
  });
});

describe('the form the cover letter names', () => {
  it('is the V0901, unless another one is enclosed', async () => {
    const { font, bold } = await fonts();
    const says = (input: CoverLetterInput) =>
      texts(buildCoverLetterPlan(input, font, bold)).join(' ');
    expect(says(base)).toContain('(V0901)');
    const other = says({ ...base, formName: 'E5816' });
    expect(other).toContain('(E5816)');
    expect(other).not.toContain('V0901');
    // Nothing else in the letter changes.
    expect(other.replace('E5816', 'V0901').replace(/\s+/g, ' ')).toBe(
      says(base).replace(/\s+/g, ' ')
    );
  });
});

describe('cover letter helpers', () => {
  it('formats dates and names', () => {
    expect(formatGermanDateLong(new Date(2026, 0, 5))).toBe('05.01.2026');
    expect(
      clientNameLastFirst({ lastName: ' Sharma ', firstName: 'Priya' })
    ).toBe('Sharma, Priya');
  });
});

describe('renderCoverLetter', () => {
  it('adds exactly one A4 page with letterhead and signature', async () => {
    const doc = await PDFDocument.create();
    await renderCoverLetter(doc, base);
    expect(doc.getPageCount()).toBe(1);
    const { width, height } = doc.getPage(0).getSize();
    expect(Math.round(width)).toBe(595);
    expect(Math.round(height)).toBe(842);
    const bytes = await doc.save();
    expect(bytes.byteLength).toBeGreaterThan(10_000);
  });
});
