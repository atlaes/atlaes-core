import Link from 'next/link';

/** Settings → what was under way when the platform was updated. */
export function AfterUpdateCard() {
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">After the update</h2>
      <p className="mt-0.5 text-xs text-gray-500">
        Claims, requests and payouts that were under way when the platform was
        updated, and which of them need a person.
      </p>
      <Link
        href="/after-update"
        className="mt-3 inline-block text-sm text-blue-600 underline"
      >
        Open the check
      </Link>
    </section>
  );
}
