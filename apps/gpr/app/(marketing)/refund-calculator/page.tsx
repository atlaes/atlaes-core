import type { Metadata } from 'next';
import Link from 'next/link';
import { AttributionCapture } from '@/lib/attribution';
import { pageAlternates } from '@/lib/hreflang';
import { calculatorGraph } from '@/lib/jsonld-calculator';
import { Blocks } from '@/components/marketing/ui/Blocks';
import { FaqList } from '@/components/marketing/ui/FaqList';
import { JsonLd } from '@/components/marketing/ui/JsonLd';
import { Section } from '@/components/marketing/ui/Section';
import { SmartLink } from '@/components/marketing/ui/SmartLink';
import { resolveTokens } from '@/content/tokens';
import { CalculatorEmbed } from './CalculatorEmbed';
import { SalaryTable } from './SalaryTable';
import { CoreCta, CoreHero, CoreRail, CoreSplit } from '../_core/CoreHero';
import '../_core/core.css';
import './refund-calculator.css';
import {
  CALC_CLOSE,
  CALC_FAQ,
  CALC_FAQ_H2,
  CALC_FORMULA,
  CALC_HERO,
  CALC_HOW_TO,
  CALC_META,
  CALC_REFUNDS,
  CALC_RULES,
  PATH,
} from '@/content/pages/refund-calculator';

export const metadata: Metadata = {
  title: CALC_META.title,
  description: CALC_META.description,
  alternates: pageAlternates({ path: PATH }),
  openGraph: {
    title: CALC_META.title,
    description: CALC_META.description,
    url: PATH,
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: CALC_META.title,
    description: CALC_META.description,
  },
};

/** "How do I calculate my German pension refund?" */
function FormulaSection() {
  const { ceiling, salary, year, check } = CALC_FORMULA;
  return (
    <section id={CALC_FORMULA.id} className="mk-hs mk-tone-plain">
      <div className="mk-container">
        <div className="mk-core-w960 mk-calc-formula">
          <h2 className="mk-h2">{CALC_FORMULA.h2}</h2>
          <Blocks blocks={CALC_FORMULA.intro} />
          <p className="mk-p">
            {ceiling.before}
            <strong>{ceiling.term}</strong> (
            <a
              className="mk-link"
              href={ceiling.link.href}
              target="_blank"
              rel="noopener noreferrer"
            >
              {ceiling.link.label}
            </a>
            ). {ceiling.after}
          </p>
          <Blocks blocks={CALC_FORMULA.formula} />
          <h3 id={salary.id} className="mk-h3">
            {salary.h3}
          </h3>
          <p className="mk-p">{salary.intro}</p>
          <SalaryTable
            labelledBy={salary.id}
            head={salary.head}
            rows={salary.rows}
          />
          {[year, check].map((s) => (
            <div key={s.id}>
              <h3 id={s.id} className="mk-h3">
                {s.h3}
              </h3>
              <Blocks blocks={s.blocks} />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export default function RefundCalculatorRoute() {
  const { fee } = CALC_CLOSE;
  return (
    <article className="mk-refund-calculator mk-core">
      <JsonLd graph={calculatorGraph()} />
      <AttributionCapture />

      {/* The calculator stands in the hero; on phones it follows the intro. */}
      <CoreHero
        size={60}
        layout="half"
        crumbs={[{ label: 'Home', href: '/' }, { label: 'Refund Calculator' }]}
        eyebrow="Free tool · Refund calculator"
        title={CALC_HERO.h1}
        aside={
          <section id="calculator" data-placement="refund-calculator">
            <div className="mk-calc-embed mk-calc-embed-narrow">
              <CalculatorEmbed />
            </div>
            <p className="mk-note mk-calc-privacy">{CALC_HERO.privacy}</p>
          </section>
        }
      >
        {CALC_HERO.intro.map((p) => (
          <p key={p} className="mk-core-lead">
            {p}
          </p>
        ))}
      </CoreHero>

      {/* How to use (725:11248): horizontal numbered timeline */}
      <section
        id="how-to-use-the-calculator"
        className="mk-hs mk-tone-surface mk-calc-how"
      >
        <div className="mk-container mk-hs-stack">
          <div className="mk-hs-stack mk-calc-how-head">
            <CoreRail index={2} label="How to use" />
            <h2 className="mk-h2 mk-h2-flush">{CALC_HOW_TO.h2}</h2>
          </div>
          <ol className="mk-calc-steps">
            {CALC_HOW_TO.steps.map(([lead, rest], i) => (
              <li key={lead}>
                <span className="mk-calc-step-n" aria-hidden="true">
                  {i + 1}
                </span>
                <h3 className="mk-calc-step-h">{lead}</h3>
                <p className="mk-p">{rest}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <FormulaSection />

      {/* Rules (744:11370): dark, numbered stacked cards */}
      <section
        id="the-rules-behind-the-verdict"
        className="mk-hs mk-tone-dark mk-calc-rules"
      >
        <div className="mk-container mk-hs-stack">
          <div className="mk-hs-stack mk-calc-how-head">
            <CoreRail index={3} label="Rules" />
            <h2 className="mk-h2 mk-h2-flush">{CALC_RULES.h2}</h2>
          </div>
          <ol className="mk-calc-rule-list">
            {CALC_RULES.sections.map((r, i) => (
              <li key={r.id} id={r.id} className="mk-calc-rule">
                <div className="mk-calc-rule-head">
                  <span className="mk-calc-rule-n" aria-hidden="true">
                    0{i + 1}
                  </span>
                  <h3 className="mk-calc-rule-h">{r.h3}</h3>
                </div>
                <div className="mk-calc-rule-body">
                  <Blocks blocks={r.blocks} />
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <Section
        id="what-refunds-actually-look-like"
        index={4}
        label="What refunds look like"
        title={CALC_REFUNDS.h2}
        className="mk-calc-refunds"
      >
        <Blocks blocks={CALC_REFUNDS.blocks} />
      </Section>

      <CoreSplit
        id="faq"
        index={5}
        label="FAQ"
        title={CALC_FAQ_H2}
        tone="surface"
      >
        <FaqList items={CALC_FAQ} />
      </CoreSplit>

      {/* Closing CTA (750:11440) */}
      <div data-placement="refund-calculator-closing">
        <CoreCta
          id="claim-your-german-pension-refund-today"
          title={CALC_CLOSE.h2}
          cta={
            <Link
              href={CALC_CLOSE.cta.href}
              className="mk-pill mk-pill-primary mk-pill-lg"
              data-claim-start="button"
            >
              {CALC_CLOSE.cta.label}
            </Link>
          }
        >
          <p className="mk-p">{CALC_CLOSE.apply}</p>
          <p className="mk-p">
            {fee.before}
            <SmartLink href={fee.link.href} className="mk-link">
              <strong>{resolveTokens(fee.link.label)}</strong>
            </SmartLink>
            {fee.between}
            <strong>{resolveTokens(fee.cap)}</strong>
            {fee.after}
          </p>
          <p className="mk-p">
            <strong>{CALC_CLOSE.promise}</strong>
          </p>
          <p className="mk-p">
            <SmartLink href={CALC_CLOSE.times.href} className="mk-link">
              {CALC_CLOSE.times.label}
            </SmartLink>
          </p>
        </CoreCta>
      </div>
    </article>
  );
}
