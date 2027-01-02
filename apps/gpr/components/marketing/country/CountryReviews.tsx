import { reviewDateLabel } from '@/content/reviews';
import type { CountryReview, CountrySection } from '@/content/types';
import { Inline } from '../ui/Inline';
import { Pill } from '../ui/Pill';
import '../home/reviews.css';

function Stars() {
  return (
    <span className="mk-review-rating" role="img" aria-label="5 out of 5 stars">
      ★★★★★
    </span>
  );
}

/** Title and text; the quotation marks span all paragraphs. */
function ReviewBody({ review }: { review: CountryReview }) {
  const last = review.text.length - 1;
  return (
    <>
      <p className="mk-review-title">{review.title}</p>
      {review.text.map((paragraph, i) => (
        <p key={i} className="mk-review-text">
          {i === 0 ? '“' : null}
          {paragraph}
          {i === last ? '”' : null}
        </p>
      ))}
    </>
  );
}

function SourceLink({ href }: { href: string }) {
  return (
    <a
      href={href}
      className="mk-link"
      target="_blank"
      rel="noopener noreferrer"
    >
      Read on Trustpilot
    </a>
  );
}

const LONG_DATE = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

/** One review above the video of the opening. */
export function FeaturedReview({ review }: { review: CountryReview }) {
  return (
    <div className="mk-review mk-copen-review">
      <Stars />
      <ReviewBody review={review} />
      <p className="mk-review-src">
        {review.name} · {review.country} ·{' '}
        <time dateTime={review.date}>
          {LONG_DATE.format(new Date(review.date))}
        </time>{' '}
        · <SourceLink href={review.sourceUrl} />
      </p>
    </div>
  );
}

/** Cards of the country's own clients, rating line and button. */
export function CountryReviews({
  cards,
  rating,
  more,
}: NonNullable<CountrySection['reviews']>) {
  return (
    <div className="mk-reviews">
      <ul className="mk-review-grid">
        {cards.map((r) => (
          <li key={r.sourceUrl} className="mk-review">
            <div className="mk-review-head">
              <span className="mk-review-name">
                <span aria-hidden="true">{r.flag} </span>
                {r.name}
              </span>
              <time className="mk-review-date" dateTime={r.date}>
                {reviewDateLabel(r.date)}
              </time>
            </div>
            <Stars />
            <ReviewBody review={r} />
            <p className="mk-review-src">
              <SourceLink href={r.sourceUrl} />
            </p>
          </li>
        ))}
      </ul>
      <p className="mk-p mk-creviews-rating">
        <span aria-hidden="true">⭐ </span>
        <Inline x={rating.x} sp={rating.sp} />
      </p>
      <div className="mk-cta-row">
        <Pill href={more.href} variant="secondary" className="mk-pill-outlined">
          {more.label}
        </Pill>
      </div>
    </div>
  );
}
