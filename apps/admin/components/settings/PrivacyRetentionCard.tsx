import Link from 'next/link';

const LINKS = [
  ['/privacy-requests', 'Open privacy requests'],
  ['/privacy-requests?tab=retention', 'Open retention periods and trial runs'],
  ['/privacy-requests?tab=test_data', 'Open test data'],
] as const;

/** Settings → the privacy pages, where periods and deletion are set. */
export function PrivacyRetentionCard() {
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Privacy requests and retention (GPR)
      </h2>
      <p className="mt-0.5 text-xs text-gray-500">
        How long each kind of record is kept, the trial runs with their
        approval, the switches for deletion, and the requests of single persons.
        They are set there, next to the records they concern.
      </p>
      <ul className="mt-3 space-y-1">
        {LINKS.map(([href, label]) => (
          <li key={href}>
            <Link href={href} className="text-sm text-blue-600 underline">
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
