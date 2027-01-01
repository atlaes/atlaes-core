import Link from 'next/link';

/** Settings → the law firms and who of them may use the portal. */
export function TeamAccessCard() {
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">Law firms</h2>
      <p className="mt-0.5 text-xs text-gray-500">
        Firms, invitations, portal members and their rights.
      </p>
      <Link
        href="/law-firms"
        className="mt-3 inline-block text-sm text-blue-600 underline"
      >
        Open law firms
      </Link>
    </section>
  );
}
