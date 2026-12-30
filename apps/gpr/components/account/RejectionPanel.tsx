import type { AccountRejection } from '@/lib/account-api';
import { formatLongDate } from './format';
import { Card, PageTitle, TextLink } from './primitives';

export const REJECTION_COPY = {
  nextUpdate: 'Your next update',
  by: (date: string) => `By ${date}`,
  // Launch handover v1.2, ch. 06.
  decision: "View the pension office's decision (PDF, German)",
  documents: 'See your documents',
} as const;

/**
 * The pension office rejected the application: what the case manager sent,
 * with the next step and the original decision. No warning colours.
 */
export function RejectionPanel({ rejection }: { rejection: AccountRejection }) {
  return (
    <>
      <PageTitle
        chip={
          <span className="acc-chip acc-chip-stage">{rejection.label}</span>
        }
      >
        {rejection.heading}
      </PageTitle>
      <Card>
        {rejection.paragraphs.map((text, i) =>
          // "What happens next?" is a heading in the text.
          /^[^.\n]{1,60}\?$/.test(text) ? (
            <h2 key={i} className="acc-tl-title">
              {text}
            </h2>
          ) : (
            <p key={i} style={{ whiteSpace: 'pre-line' }}>
              {text}
            </p>
          )
        )}
        <p>
          {rejection.documentUrl ? (
            <a
              href={rejection.documentUrl}
              target="_blank"
              rel="noreferrer"
              className="acc-link"
            >
              {REJECTION_COPY.decision}
            </a>
          ) : (
            <TextLink href="/account/documents">
              {REJECTION_COPY.documents}
            </TextLink>
          )}
        </p>
      </Card>
      {rejection.promisedDate ? (
        <Card title={REJECTION_COPY.nextUpdate}>
          <p className="acc-card-big">
            {REJECTION_COPY.by(formatLongDate(rejection.promisedDate))}
          </p>
        </Card>
      ) : null}
    </>
  );
}
