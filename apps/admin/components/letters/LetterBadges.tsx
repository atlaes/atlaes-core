'use client';

import Link from 'next/link';
import { badges } from '@/lib/letter-review-rules';
import type { AdminLetter } from '@/lib/letters-api';
import { Pill, formatDate } from '@/components/ui';

const isOpen = (l: AdminLetter) =>
  l.status !== 'outside' &&
  (l.status === 'needs_review' || l.nextStepStatus === 'pending');

/** The read deadline and what holds the letter up, on its card. */
export function LetterBadges({ letter: l }: { letter: AdminLetter }) {
  return (
    <>
      {badges(l.reading, isOpen(l), (d) => formatDate(d)).map((b) => (
        <Pill key={b.text} tone={b.tone}>
          {b.text}
        </Pill>
      ))}
    </>
  );
}

/** Above the next step: why the letter cannot be closed yet. */
export function OriginalNotice({ letter: l }: { letter: AdminLetter }) {
  if (!l.reading?.original) return null;
  return (
    <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
      {l.reading.original === 'translating'
        ? 'The translation is being made. The letter cannot be closed before.'
        : l.reading.original === 'legible_copy'
          ? 'Part of this letter cannot be read. It can only be closed by asking the client for a legible copy.'
          : 'A German reader has to check the original before this letter can be closed.'}{' '}
      <Link href={`/letters/${l.id}`} className="font-medium underline">
        Open the full-screen review
      </Link>
    </p>
  );
}
