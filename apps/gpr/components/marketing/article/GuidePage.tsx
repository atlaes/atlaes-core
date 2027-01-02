import type { Metadata } from 'next';
import EligibilityContainer from '@/components/eligibility/EligibilityContainer';
import guide, {
  GUIDE_ANCHOR_ALIASES,
  GUIDE_BODY_HTML,
  GUIDE_COVER,
  GUIDE_PUBLISHED,
  GUIDE_REVIEW_LINE,
  GUIDE_TIMING_HTML,
  GUIDE_UPDATED,
} from '@/content/articles/how-to-get-a-german-pension-refund';
import { REVIEWER } from '@/content/site';
import { resolveTokens } from '@/content/tokens';
import { prepareGuide } from '@/lib/guide-html';
import { guideGraph } from '@/lib/jsonld-guide';
import { JsonLd } from '../ui/JsonLd';
import { ArticleHero, ArticleLayout } from './ArticlePage';
import { articleMetadata } from './metadata';
import './guide.css';

export function guideMetadata(): Metadata {
  const base = articleMetadata(guide);
  return {
    ...base,
    authors: [{ name: REVIEWER.name }],
    openGraph: {
      ...base.openGraph,
      type: 'article',
      images: [GUIDE_COVER],
      publishedTime: GUIDE_PUBLISHED,
      modifiedTime: GUIDE_UPDATED,
      authors: [REVIEWER.name],
    },
    twitter: { ...base.twitter, images: [GUIDE_COVER] },
  };
}

const prepared = prepareGuide(GUIDE_BODY_HTML, {
  timingHtml: resolveTokens(GUIDE_TIMING_HTML),
  aliases: GUIDE_ANCHOR_ALIASES,
});

/** The client's checked-in text (lib/complete-guide.test.ts proves it inert). */
function GuideText({ html }: { html: string }) {
  return (
    <div className="mk-guide-text" dangerouslySetInnerHTML={{ __html: html }} />
  );
}

/**
 * The complete guide in the article template: shared hero and column, the
 * client's HTML as the body and the shared calculator in its one slot.
 */
export function GuidePage() {
  return (
    <article className="mk-art mk-art-post mk-guide">
      <JsonLd
        graph={guideGraph({
          page: guide,
          datePublished: GUIDE_PUBLISHED,
          dateModified: GUIDE_UPDATED,
          image: GUIDE_COVER.url,
        })}
      />
      <ArticleHero
        lang={guide.lang}
        crumbs={guide.crumbs}
        eyebrow={guide.eyebrow}
        h1={guide.h1}
        showReviewer={guide.showReviewer}
        reviewLine={guide.reviewLine}
      >
        <p className="mk-art-review">{resolveTokens(GUIDE_REVIEW_LINE)}</p>
      </ArticleHero>
      <ArticleLayout lang={guide.lang} rail={guide.rail} toc={prepared.toc}>
        <GuideText html={prepared.before} />
        <div className="mk-guide-calculator" data-placement="cornerstone">
          <EligibilityContainer flowType="calc" embedded />
        </div>
        <GuideText html={prepared.after} />
      </ArticleLayout>
    </article>
  );
}
