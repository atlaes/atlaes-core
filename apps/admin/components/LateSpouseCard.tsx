'use client';

import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Eye } from 'lucide-react';
import {
  getDocumentDownloadUrl,
  getLateSpouse,
  type LateSpouseState,
} from '@/lib/admin-api';
import type { ViewerDoc } from '@/components/DocumentViewer';
import {
  Button,
  ErrorText,
  Pill,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
} from '@/components/ui';

const DOCUMENT_LABELS: Record<
  LateSpouseState['documents'][number]['role'],
  string
> = {
  death_certificate: 'Death certificate',
  deceased_passport: 'Late spouse’s passport',
  marriage_certificate: 'Marriage certificate',
};

/** Calendar dates go through as text, so no time zone can shift the day. */
function show(value: string | null): string | null {
  const m = value?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : value;
}

const missingValue = <span className="text-amber-700">missing</span>;
const none = <span className="text-gray-400">—</span>;

/**
 * Surviving-spouse claims: the late spouse is the insured person. Ops fill
 * the survivor pack by hand, so this shows the confirmed details next to
 * what the documents say, with the notes to check before filing.
 * Read-only.
 */
export function LateSpouseCard({
  claimId,
  employers,
  version,
  restrictedDocuments,
  wrap,
  onPreview,
}: {
  claimId: string;
  /** The late spouse's (lib/claim-employer-rules.ts). */
  employers: { label: string; value: string | null };
  /** The claim's updatedAt: a changed claim loads the details again. */
  version: string;
  /** Closed case: document ids this person may not open. */
  restrictedDocuments: ReadonlySet<string>;
  wrap: (body: ReactNode) => ReactNode;
  onPreview: (doc: ViewerDoc) => void;
}) {
  const q = useQuery({
    queryKey: ['admin-claim-late-spouse', claimId, version],
    queryFn: () => getLateSpouse(claimId),
  });

  if (q.isLoading) return null;
  if (q.isError)
    return wrap(
      <ErrorText
        error={q.error}
        fallback="Could not load the late spouse’s details"
      />
    );
  const s = q.data;
  if (!s?.applicable) return null;

  const optional = new Set(['birthName', 'formerNames']);
  const facts: [string, ReactNode][] = [
    [
      'Death from an accident, occupational disease or service injury (V0901 9.1)',
      s.deathFromAccident === null
        ? missingValue
        : s.deathFromAccident
          ? 'Yes'
          : 'No',
    ],
    ['German pension insurance number', s.svNummer ?? 'Not given'],
    [employers.label, employers.value || 'Not given'],
    ['Place of death (from the certificate)', s.placeOfDeath ?? none],
    ['Passport number (from the passport)', s.passportNumber ?? none],
    [
      'Marriage certificate issued',
      show(s.marriageCertificateIssueDate) ?? missingValue,
    ],
    ['Date of marriage (from the certificate)', show(s.marriageDate) ?? none],
  ];

  return wrap(
    <div className="space-y-4">
      <p className="text-xs text-gray-500">
        The survivor pack is prepared by hand: V0901 with 1.2 and sections 3 and
        9, the late spouse as the insured person. “Confirmed” is what the client
        checked; the other columns are what we read from the documents.
      </p>

      {s.notes.length > 0 && (
        <div className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p className="font-medium">Check before filing</p>
          <ul className="mt-1 list-disc pl-5">
            {s.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      )}
      {s.missing.length > 0 && (
        <div className="rounded-md border border-gray-200 px-3 py-2 text-sm text-gray-700">
          <p className="font-medium">Still open in the client’s intake</p>
          <ul className="mt-1 list-disc pl-5">
            {s.missing.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      )}

      <Table minWidth={640}>
        <TableHead>
          <Th>Detail</Th>
          <Th>Confirmed</Th>
          <Th>Death certificate</Th>
          <Th>Passport</Th>
        </TableHead>
        <TableBody>
          {s.fields.map((f) => (
            <tr key={f.key} className={f.differs ? 'bg-amber-50' : undefined}>
              <Td className="text-gray-600">{f.label}</Td>
              <Td nowrap={false}>
                <span className="text-gray-900">
                  {show(f.confirmed) ??
                    (f.key === 'causeOfDeath' && s.causeUnknown
                      ? 'Client does not know'
                      : optional.has(f.key)
                        ? none
                        : missingValue)}
                </span>
                {f.differs && (
                  <span className="ml-2">
                    <Pill tone="wait">Differs</Pill>
                  </span>
                )}
              </Td>
              <Td nowrap={false} className="text-gray-600">
                {show(f.deathCertificate) ?? none}
              </Td>
              <Td nowrap={false} className="text-gray-600">
                {show(f.passport) ?? none}
              </Td>
            </tr>
          ))}
        </TableBody>
      </Table>

      <dl className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-gray-500">{label}</dt>
            <dd className="break-words text-sm text-gray-900">{value}</dd>
          </div>
        ))}
      </dl>

      {s.documents.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {s.documents.map((d) => (
            <Button
              key={d.role}
              size="sm"
              disabled={restrictedDocuments.has(d.documentId)}
              title={
                restrictedDocuments.has(d.documentId)
                  ? 'Closed case: this document is restricted.'
                  : undefined
              }
              onClick={() =>
                onPreview({
                  title: d.fileName,
                  subtitle: DOCUMENT_LABELS[d.role],
                  fileType: d.fileType,
                  load: () => getDocumentDownloadUrl(claimId, d.documentId),
                })
              }
            >
              <Eye className="h-3.5 w-3.5" />
              {DOCUMENT_LABELS[d.role]}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
