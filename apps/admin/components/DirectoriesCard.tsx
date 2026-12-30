import Link from 'next/link';

/** Settings → the directories; managers have no menu entry for them. */
export function DirectoriesCard() {
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">Directories</h2>
      <p className="mt-0.5 text-xs text-gray-500">
        Employers suggested in the client forms.
      </p>
      <Link
        href="/employers"
        className="mt-3 inline-block text-sm text-blue-600 underline"
      >
        Open employers
      </Link>
    </section>
  );
}
