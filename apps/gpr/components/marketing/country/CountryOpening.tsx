import type { Block, CountryOpeningData } from '@/content/types';
import { Blocks } from '../ui/Blocks';
import { Inline } from '../ui/Inline';
import { Pill } from '../ui/Pill';
import { SmartLink } from '../ui/SmartLink';
import { HeroGlyph } from '../motion/HeroGlyph';
import { HeroCrumbs, type CountryHeroProps } from './CountryHero';
import { FeaturedReview } from './CountryReviews';

export interface CountryOpeningProps {
  crumbs: CountryHeroProps['crumbs'];
  eyebrow: string;
  h1: string;
  hero: Block[];
  glanceLabel: string;
  opening: CountryOpeningData;
  /** `data-placement` of the claim button. */
  placement: string;
}

/**
 * First screen of the revised country guides: the hero of `CountryHero`
 * with a checklist in the "At a glance" card, the rating and the actions
 * right under it, then the featured review and the video. The HTML order is
 * the phone order; on wide screens the card column sits beside the rest.
 */
export function CountryOpening({
  crumbs,
  eyebrow,
  h1,
  hero,
  glanceLabel,
  opening,
  placement,
}: CountryOpeningProps) {
  const { primary, secondary, video } = opening;
  return (
    <header className="mk-chero" data-placement={placement}>
      <HeroGlyph className="mk-chero-deco" />
      <div className="mk-chero-inner">
        <HeroCrumbs crumbs={crumbs} />
        <div className="mk-copen">
          <div className="mk-chero-copy mk-copen-copy">
            <p className="mk-chero-eyebrow">›› {eyebrow.toUpperCase()}</p>
            <h1 className="mk-h1">{h1}</h1>
            <div className="mk-chero-text">
              <Blocks blocks={hero} />
            </div>
          </div>
          <div className="mk-copen-side">
            <section className="mk-glance" aria-label={glanceLabel}>
              <p className="mk-glance-label">{glanceLabel.toUpperCase()}</p>
              <p className="mk-copen-intro">{opening.intro}</p>
              <ul className="mk-glance-list">
                {opening.checklist.map((item) => (
                  <li key={item.x}>
                    <span aria-hidden="true">✅ </span>
                    <Inline
                      x={item.x}
                      sp={item.sp}
                      linkClassName="mk-link mk-copen-strong"
                    />
                  </li>
                ))}
              </ul>
            </section>
            <p className="mk-copen-rating">
              <span aria-hidden="true">⭐ </span>
              <Inline x={opening.rating.x} sp={opening.rating.sp} />
            </p>
            <div className="mk-cta-row mk-chero-actions">
              <Pill href={primary.href} size="lg" claimStart="button">
                {primary.label}
              </Pill>
              <SmartLink
                href={secondary.href}
                className="mk-link mk-copen-strong"
              >
                {secondary.label}
              </SmartLink>
            </div>
            <p className="mk-copen-note">{opening.note}</p>
          </div>
          <div className="mk-copen-media">
            <FeaturedReview review={opening.review} />
            {/* preload="none": nothing is fetched from the video's host
                before the visitor presses play. */}
            <video
              className="mk-copen-video"
              src={video.src}
              title={video.title}
              aria-label={video.title}
              controls
              playsInline
              preload="none"
            />
          </div>
        </div>
      </div>
    </header>
  );
}
