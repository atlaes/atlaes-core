/**
 * Stale-figure guard (Stage C, 9 Dec 2026).
 *
 * Resolves the copy of every content module and fails on any figure that
 * gpr-figures.json (release 2026-Q4) lists as superseded, and on the
 * retired claims it names. A page rebuilt from an old handoff must not
 * bring old numbers back; refresh tokens.json and this list together.
 *
 * Allowed: the processing-time page's Release history keeps the
 * superseded Q3 row by design (gpr-figures.json "allowed_history").
 */
import { describe, expect, it } from 'vitest';
import { resolveTokens, t } from '@/content/tokens';

const modules = {
  ...import.meta.glob('../content/**/*.ts', { eager: true }),
  ...import.meta.glob('../components/**/*-content.ts', { eager: true }),
  ...import.meta.glob('../app/**/content.ts', { eager: true }),
} as Record<string, Record<string, unknown>>;

/** Superseded display forms (gpr-figures.json → figures[].replace). */
const STALE: string[] = [
  // processing time (Q3)
  '76.3%',
  '229 of 300',
  '229/300',
  '61.7%',
  '185 of 300',
  '185/300',
  '93.3%',
  '280 of 300',
  '280/300',
  '40.5 days',
  'about 41 days',
  'GPR-PTS-2026-Q3-v3',
  // overall refund values (Q3 and earlier passes)
  '€11,571.66',
  '€11,572',
  'around €11,600',
  '€11,546',
  '€11,498',
  '€11,438',
  '€10,327',
  'GPR-RFS-2026-Q3-v1',
  '24 August 2026',
  // range of completed refunds on record (before Johannes, 16 Dec 2026)
  '€53,000',
  '53.000 €',
  'under €200 to over',
  'unter 200 € bis',
  // country segments (Q3 and the August pass)
  '€13,407',
  '€13,391',
  '€12,698',
  '€11,282',
  '€11,348',
  '€9,509',
  '€7,615',
  '€7,438',
  '€5,902',
  '€12,859',
  '€12,237',
  '€11,027',
  '€6,867',
  '€10,978',
  '€8,649',
  '€8,638',
  '€7,698',
  '€6,417',
  '€5,121',
  // reviews (Q3)
  // reviews (profile check of 24 November, before 30 December 2026)
  'more than 1,300',
  '1,300+',
  'checked 24 November 2026',
  '1,252',
  'more than 1,250',
  '1,250+',
  '1,256',
  '1,007',
  '245 submitted',
  // German formats on /rentenbeitragserstattung
  '76,3 %',
  '229 von 300',
  '11.571,66',
  '10.327,10',
  '93,3 %',
  'rund 41 Tagen',
  '1.250 Bewertungen',
  '1.300 Bewertungen',
  // retired figures from passes before 2026-Q3
  '€12,634',
  '€14,478',
  '€10,542',
  '€18,500',
  '€16,771',
  '€20,719',
  '€178.50',
];

/** gpr-figures.json → retired_claims (patterns) + rfs_population. */
const RETIRED: RegExp[] = [
  /(?:most|majority of)[^.]{0,60}(?:eight|8)\s+weeks/i,
  /(?:eight|8)\s+weeks\s+on\s+average/i,
  /on\s+average[^.]{0,110}(?:eight|8)\s+weeks/i,
  /only\s+takes?\s+(?:eight|8)\s+weeks/i,
  /in\s+as\s+little\s+as\s+(?:eight|8)\s+weeks/i,
  /within\s+24\s+hours/i,
  /innerhalb\s+von\s+24\s+Stunden/i,
  /(?<!not\s)independently\s+verified(?!\?)/i,
  /verified\s+(?:client\s+|customer\s+)?reviews/i,
  /verifizierte\s+(?:Kunden)?[Bb]ewertungen/,
  /500\s+most\s+recent/i,
  /thousands\s+of\s+(?:clients|cases|customers|refunds)/i,
  /2026\s+Q3|Q3\s+2026|Q[34]\s+experience|\(2026 Q4/,
  /retained completed paid cases\s*[—–-]?\s*(?:across\s+)?all nationalities/i,
  /refunds?\s+we\s+paid\s+out\s+in\s+\d{4}/i,
  /1[,.]00[67]\s+(?:reviews\s+)?(?:aggregated|from)/i,
  /24[05]\s+(?:reviews\s+)?submitted/i,
];

/** "25 August 2026" is stale only where it dates a dataset or a review check. */
const AUG25_STALE =
  /(?:calculat|dated|analysis|dataset|GPR-(?:PTS|RFS)|check|ProvenExpert)[^.]{0,60}25 August 2026/i;

/**
 * The homepage amount FAQ, /faqs, the calculator and /india state the range
 * as "under €200 to over €77,000" (handovers of 30 December 2026). Every
 * other page keeps
 * "€112 to over €77,000", so the old lower bound stays stale there.
 */
const HOME_RANGE = 'under €200 to over €77,000';

const ALLOWED_HISTORY =
  /GPR-PTS-2026-Q3-v3 — superseded 23 November 2026\.[^']*/;

function strings(value: unknown, out: string[], seen = new Set<unknown>()) {
  if (typeof value === 'string') out.push(value);
  else if (value && typeof value === 'object' && !seen.has(value)) {
    seen.add(value);
    for (const v of Object.values(value)) strings(v, out, seen);
  }
  return out;
}

const rendered = Object.entries(modules)
  .filter(([path]) => !/tokens\.ts$|\.test\.ts$/.test(path))
  .map(([path, mod]) => ({
    path,
    text: strings(mod, [])
      .map((s) => resolveTokens(s))
      .join('\n')
      .replace(ALLOWED_HISTORY, '')
      .split(
        /(home\/home-content|pages\/faqs|pages\/refund-calculator|countries\/(?:india|index))\.ts$/.test(
          path
        )
          ? HOME_RANGE
          : '\0'
      )
      .join(''),
  }));

describe('stale quarterly figures (gpr-figures.json 2026-Q4)', () => {
  it('scans the content modules', () => {
    expect(rendered.length).toBeGreaterThan(60);
  });

  it('renders no superseded figure', () => {
    const hits = rendered.flatMap(({ path, text }) =>
      STALE.filter((s) => text.includes(s)).map((s) => `${path}: ${s}`)
    );
    expect(hits).toEqual([]);
  });

  it('renders no retired claim', () => {
    const hits = rendered.flatMap(({ path, text }) =>
      [...RETIRED, AUG25_STALE]
        .filter((re) => re.test(text))
        .map((re) => `${path}: ${text.match(re)?.[0]}`)
    );
    expect(hits).toEqual([]);
  });

  it('carries the 2026-Q4 values', () => {
    expect(t('M-04.mean')).toBe('€11,351.19');
    expect(t('M-04.median')).toBe('€9,601.78');
    expect(t('M-04.calculatedOn')).toBe('25 November 2026');
    expect(t('M-12.pct')).toBe('78.0%');
    expect(t('M-19.medianDays')).toBe('35');
    expect(t('M-20.pct')).toBe('95.0%');
    expect(t('M-16.countFloor')).toBe('1,380');
    expect(t('M-15.checkedOn')).toBe('30 December 2026');
    expect([t('M-05.mean'), t('M-05.median')]).toEqual(['€13,043', '€12,063']);
    expect([t('M-06.mean'), t('M-06.median')]).toEqual(['€11,088', '€8,822']);
    expect([t('M-07.mean'), t('M-07.median')]).toEqual(['€8,232', '€6,813']);
    expect([t('M-09.mean'), t('M-09.median')]).toEqual(['€10,760', '€7,500']);
    expect([t('M-10.mean'), t('M-10.median')]).toEqual(['€10,879', '€8,605']);
    expect([t('M-11.mean'), t('M-11.median')]).toEqual(['€8,473', '€7,137']);
    expect([t('M-21.mean'), t('M-21.median')]).toEqual(['€7,271', '€5,486']);
  });
});
