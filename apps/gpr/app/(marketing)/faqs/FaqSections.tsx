import { Fragment } from 'react';
import Link from 'next/link';
import { Section } from '@/components/marketing/ui/Section';
import { isExternalHref } from '@/content/registries/links';
import type { FaqRun, FaqSection } from '@/content/pages/faqs';
import { FaqToggle } from './FaqToggle';

/** Links that take the visitor into the claim flow (lead-source marks). */
const CLAIM_PATH = '/get-your-refund';

/** Text runs with emphasis and links, as the import file writes them. */
export function FaqRuns({ runs }: { runs: FaqRun[] }) {
  return (
    <>
      {runs.map((run, i) => {
        let text = <>{run.text}</>;
        if (run.italic) text = <em>{text}</em>;
        if (run.bold) text = <strong>{text}</strong>;
        if (!run.href) return <Fragment key={i}>{text}</Fragment>;
        if (isExternalHref(run.href)) {
          return (
            <a
              key={i}
              href={run.href}
              className="mk-link"
              target="_blank"
              rel="noopener noreferrer"
            >
              {text}
            </a>
          );
        }
        return (
          <Link
            key={i}
            href={run.href}
            className="mk-link"
            data-claim-start={run.href === CLAIM_PATH ? 'button' : undefined}
          >
            {text}
          </Link>
        );
      })}
    </>
  );
}

/** The question groups: one H2 per group, one H3 per question. */
export function FaqSections({ sections }: { sections: FaqSection[] }) {
  return (
    <>
      {sections.map((section, i) => (
        <Section
          key={section.id}
          id={section.id}
          index={i + 1}
          label={section.heading}
          title={section.heading}
          tone={i % 2 ? 'surface' : 'plain'}
          className="mk-faqs-topic"
        >
          <div className="mk-faq" data-placement={'faq-' + section.id}>
            {section.items.map((item, n) => (
              <FaqToggle
                key={item.id}
                id={item.id}
                question={item.question}
                defaultOpen={n === 0}
              >
                {item.paragraphs.map((p, k) => (
                  <p key={k} className="mk-p">
                    <FaqRuns runs={p.runs} />
                  </p>
                ))}
              </FaqToggle>
            ))}
          </div>
        </Section>
      ))}
    </>
  );
}
