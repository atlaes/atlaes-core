import type { ClaimAttribution } from '@/lib/partners-api';
import { MILESTONES, SIGNAL_RESULTS } from '@/lib/partner-rules';
import { formatDate } from '@/components/ui';

/**
 * Claim page, Partner card: what else named a partner for this refund,
 * every change, and the day each step was first reached.
 */
export function PartnerHistory({
  attribution: a,
  label,
}: {
  attribution: ClaimAttribution;
  label: (id: string | null) => string | null;
}) {
  const { signals, changes } = a.introduction;
  // Staff corrections are listed by the card itself.
  const other = changes.filter((c) => c.next.origin !== 'staff');
  const on = (d: string | null) => (d ? formatDate(d) : 'day not known');
  return (
    <>
      {signals.length > 0 && (
        <details>
          <summary className="cursor-pointer text-gray-600">
            Other introductions ({signals.length})
          </summary>
          <ol className="mt-1 space-y-0.5 text-xs text-gray-600">
            {signals.map((s) => (
              <li key={s.key}>
                {label(s.partner)}, {on(s.introducedAt)}
                {s.reference ? ` (${s.reference})` : ''}:{' '}
                {SIGNAL_RESULTS[s.result] ?? s.result}
              </li>
            ))}
          </ol>
        </details>
      )}
      {other.length > 0 && (
        <details>
          <summary className="cursor-pointer text-gray-600">
            Changes by a later record ({other.length})
          </summary>
          <ol className="mt-1 space-y-0.5 text-xs text-gray-600">
            {other.map((c) => (
              <li key={c.at}>
                {formatDate(c.at, true)}: {label(c.previous.partner) ?? 'none'}{' '}
                ({on(c.previous.introducedAt)}) →{' '}
                {label(c.next.partner) ?? 'none'} ({on(c.next.introducedAt)}).{' '}
                {c.reason}
              </li>
            ))}
          </ol>
        </details>
      )}
      {a.milestones.length > 0 && (
        <details>
          <summary className="cursor-pointer text-gray-600">
            Steps of the refund
          </summary>
          <dl className="mt-1 grid grid-cols-[14rem_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs text-gray-600">
            {a.milestones.map((m) => (
              <div key={m.milestone} className="contents">
                <dt>{MILESTONES[m.milestone] ?? m.milestone}</dt>
                <dd className="text-gray-900">
                  {formatDate(m.reachedOn)}
                  {m.grossEur ? `, €${m.grossEur}` : ''}
                  {m.now && (
                    <span className="text-amber-700">
                      {' '}
                      (the case now says {formatDate(m.now.reachedOn)}
                      {m.now.grossEur ? `, €${m.now.grossEur}` : ''})
                    </span>
                  )}
                </dd>
              </div>
            ))}
            <dt>Our fee collected</dt>
            <dd>not recorded in the platform</dd>
          </dl>
        </details>
      )}
    </>
  );
}
