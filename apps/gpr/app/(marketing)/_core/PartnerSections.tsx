import { Blocks } from '@/components/marketing/ui/Blocks';
import { Inline } from '@/components/marketing/ui/Inline';
import { Section } from '@/components/marketing/ui/Section';
import type { Block, PartnerSection, RichText } from '@/content/types';
import { CoreRail, CoreSplit } from './CoreHero';

/**
 * Content sections of the partner landings (/phoebe, /creet): one H2 each,
 * rendered by shape — H3 groups → numbered rule rows, a list → dark
 * numbered cards, bold-lead paragraphs → "what to expect" tiles, anything
 * else → a plain section.
 */
export type { PartnerSection };

/** Text of a paragraph block and its bold lead ("Amount."). */
function leadOf(b: Block): { lead: string; rest: RichText } | null {
  if (b.t !== 'p') return null;
  const bold = b.sp ? b.sp.find((sp) => sp.k === 'b') : undefined;
  if (!bold || b.x.indexOf(bold.x) !== 0) return null;
  return {
    lead: bold.x,
    rest: {
      x: b.x.slice(bold.x.length).trim(),
      sp: (b.sp || []).filter((sp) => sp !== bold),
    },
  };
}

interface RuleRow {
  n: string;
  title: string;
  body: Block[];
}

/** "1. Citizenship — …" H3 groups → numbered rows; leading blocks → intro. */
function ruleRows(blocks: Block[]): { intro: Block[]; rows: RuleRow[] } {
  const intro: Block[] = [];
  const rows: RuleRow[] = [];
  blocks.forEach((b) => {
    if (b.t === 'h3') {
      const m = /^(\d+)\.\s*(.*)$/.exec(b.x);
      rows.push({
        n: m ? (m[1].length < 2 ? '0' + m[1] : m[1]) : '',
        title: m ? m[2] : b.x,
        body: [],
      });
    } else if (rows.length) {
      rows[rows.length - 1].body.push(b);
    } else {
      intro.push(b);
    }
  });
  return { intro, rows };
}

function RulesSection({ s, index }: { s: PartnerSection; index: number }) {
  const { intro, rows } = ruleRows(s.blocks);
  return (
    <section id={s.id} className="mk-hs mk-tone-plain">
      <div className="mk-container mk-hs-stack">
        <div className="mk-hs-stack mk-core-head">
          <CoreRail index={index} label={s.label} />
          <h2 className="mk-h2 mk-h2-flush">{s.h2}</h2>
          <Blocks blocks={intro} />
        </div>
        <ol className="mk-core-rows">
          {rows.map((r) => (
            <li key={r.title} className="mk-core-row">
              <div className="mk-core-row-title">
                {r.n ? (
                  <span className="mk-core-row-n" aria-hidden="true">
                    {r.n}
                  </span>
                ) : null}
                <h3 className="mk-core-row-h">{r.title}</h3>
              </div>
              <div className="mk-core-row-body">
                <Blocks blocks={r.body} />
              </div>
            </li>
          ))}
        </ol>
        {s.after && s.after.length ? (
          <div className="mk-core-w960">
            <Blocks blocks={s.after} />
          </div>
        ) : null}
      </div>
    </section>
  );
}

function ServiceSection({ s, index }: { s: PartnerSection; index: number }) {
  const ul = s.blocks.find((b) => b.t === 'ul');
  const items = ul && ul.t === 'ul' ? ul.items : [];
  const at = ul ? s.blocks.indexOf(ul) : s.blocks.length;
  const before = s.blocks.slice(0, at);
  const after = s.blocks.slice(at + 1);
  return (
    <section id={s.id} className="mk-hs mk-tone-dark">
      <div className="mk-container mk-hs-stack">
        <div className="mk-hs-stack mk-core-head">
          <CoreRail index={index} label={s.label} />
          <h2 className="mk-h2 mk-h2-flush">{s.h2}</h2>
        </div>
        <div className="mk-core-w960">
          <Blocks blocks={before} />
        </div>
        <ol className="mk-core-dark-grid">
          {items.map((it, i) => (
            <li key={i} className="mk-core-dark-card">
              <span className="mk-core-dark-n" aria-hidden="true">
                {i < 9 ? '0' + (i + 1) : i + 1}
              </span>
              <p>
                <Inline x={it.x} sp={it.sp} />
              </p>
            </li>
          ))}
        </ol>
        {after.length ? (
          <div className="mk-core-foot">
            <Blocks blocks={after} />
          </div>
        ) : null}
      </div>
    </section>
  );
}

function ExpectSection({ s, index }: { s: PartnerSection; index: number }) {
  return (
    <CoreSplit
      id={s.id}
      index={index}
      label={s.label}
      title={s.h2}
      tone="surface"
      deco
    >
      <ul className="mk-core-tiles">
        {s.blocks.map((b, i) => {
          const l = leadOf(b);
          return (
            <li key={i} className="mk-core-tile">
              {l ? (
                <>
                  <h3 className="mk-core-tile-h">{l.lead}</h3>
                  <p className="mk-p">
                    <Inline x={l.rest.x} sp={l.rest.sp} />
                  </p>
                </>
              ) : (
                <Blocks blocks={[b]} />
              )}
            </li>
          );
        })}
      </ul>
    </CoreSplit>
  );
}

/** The sections in order; rails are numbered from `firstIndex`. */
export function PartnerSections({
  sections,
  firstIndex,
}: {
  sections: PartnerSection[];
  firstIndex: number;
}) {
  return (
    <>
      {sections.map((s, i) => {
        const index = i + firstIndex;
        if (s.blocks.some((b) => b.t === 'h3'))
          return <RulesSection key={s.id} s={s} index={index} />;
        if (s.blocks.some((b) => b.t === 'ul'))
          return <ServiceSection key={s.id} s={s} index={index} />;
        if (s.blocks.every((b) => leadOf(b)))
          return <ExpectSection key={s.id} s={s} index={index} />;
        return (
          <Section
            key={s.id}
            id={s.id}
            index={index}
            label={s.label}
            title={s.h2}
            tone="surface"
          >
            <Blocks blocks={s.blocks} />
          </Section>
        );
      })}
    </>
  );
}
