import Link from 'next/link';

/** Follow-ups → the call screen. */
export function CallsLink() {
  return (
    <p className="mb-3 text-sm text-gray-600">
      <Link
        href="/calls"
        className="font-medium text-brand-dark hover:underline"
      >
        Open DRV calls
      </Link>{' '}
      to log a call and set the next follow-up.
    </p>
  );
}
