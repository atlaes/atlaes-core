import Link from 'next/link';
import type { FirmExceptions as Exceptions } from '@/lib/law-firm-monitor-api';
import {
  firmExceptionText,
  monitorHref,
  shortFirmName,
} from '@/lib/law-firm-monitor-rules';
import { Pill } from '@/components/ui';

/** What is late at the law firm, on the managers' list. No tasks. */
export function FirmExceptions({ data }: { data: Exceptions }) {
  if (data.failed)
    return (
      <p className="mb-3 text-sm text-red-700">
        Could not load the warnings about the law firm.
      </p>
    );
  if (data.lines.length === 0) return null;
  return (
    <ul className="mb-3 divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white text-sm">
      {data.lines.map((e) => (
        <li
          key={e.reason}
          className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2"
        >
          <Pill tone={e.reason === 'firm_statements' ? 'bad' : 'wait'}>
            Law firm
          </Pill>
          <span className="text-gray-900">
            {firmExceptionText(e, shortFirmName(data.firm), data.postingDays)}
          </span>
          <Link
            href={monitorHref(e.list)}
            className="text-blue-600 underline sm:ml-auto"
          >
            Open the list
          </Link>
        </li>
      ))}
    </ul>
  );
}
