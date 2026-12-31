'use client';

import { useEffect, useState } from 'react';
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  getIntroductions,
  getPartnerRegister,
  importLegacySheet,
  recordIntroduction,
  type ApplyOutcome,
  type IntroductionChannel,
  type LegacyImportResult,
  type LegacySheet,
} from '@/lib/partners-api';
import {
  Button,
  EmptyState,
  ErrorText,
  Field,
  PageHeader,
  Spinner,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
  formatDate,
  inputClass,
} from '@/components/ui';
import { ManagerOnlyPage } from '@/components/ManagerOnly';
import { PartnerRegisterSection } from '@/components/PartnerRegisterSection';
import { PartnerReportSection } from '@/components/PartnerReportSection';
import { PartnerSourceCheck } from '@/components/PartnerSourceCheck';

/**
 * Partner introductions (Johannes, 16 Dec 2026, "GPR partner attribution"
 * § 3 and § 5.3): record an introduction by e-mail before the person has an
 * account (an All About Berlin e-mail, an Afarly case), and import the
 * Wix-era Leads / V0900 / Wegzug sheets. An account with that e-mail takes
 * the earliest introduction; one that already has another partner keeps it
 * (correct it on the claim's Partner card).
 */

const OUTCOME: Record<ApplyOutcome, string> = {
  applied: 'The account with this e-mail now has this partner.',
  no_account:
    'No account with this e-mail yet: it takes this partner when it is created.',
  already_credited: 'The account already has this partner.',
  replaced:
    'This introduction is earlier or better documented, so it took the place of the other partner',
  after_order:
    'Kept on file only: the client had already ordered before this introduction.',
  conflict: 'The account already has another partner',
};

const CHANNELS: Array<[IntroductionChannel, string]> = [
  ['email', 'E-mail introduction'],
  ['partner_case', 'Partner case (e.g. Afarly case ID)'],
  ['manual', 'Other documented introduction'],
];

const IMPORT_EFFECTS: Record<string, string> = {
  applied: 'Gets the partner of the sheet',
  replaced: 'Partner replaced',
  conflict: 'Stays; a manager decides',
};

const SEARCH_DELAY_MS = 300;

const today = () => new Date().toISOString().slice(0, 10);

export default function PartnersPage() {
  return (
    <ManagerOnlyPage
      capability="partners.manage"
      title="Partners"
      message="Only managers can open the partner introductions"
    >
      <PartnersContent />
    </ManagerOnlyPage>
  );
}

function PartnersContent() {
  const queryClient = useQueryClient();
  const register = useQuery({
    queryKey: ['admin-partner-register'],
    queryFn: getPartnerRegister,
    staleTime: 60 * 60 * 1000,
  });
  const label = (id: string | null) =>
    id ? (register.data?.find((p) => p.id === id)?.label ?? id) : '—';

  // ------------------------------------------------------------ record
  const empty = {
    email: '',
    partner: '',
    placement: '',
    channel: 'email' as IntroductionChannel,
    introducedOn: today(),
    reference: '',
    evidence: '',
  };
  const [form, setForm] = useState(empty);
  const record = useMutation({
    mutationFn: () =>
      recordIntroduction({
        email: form.email.trim(),
        partner: form.partner,
        placement: form.placement.trim() || null,
        channel: form.channel,
        introducedOn: form.introducedOn,
        reference: form.reference.trim() || null,
        evidence: form.evidence.trim() || null,
      }),
    onSuccess: () => {
      setForm(empty);
      queryClient.invalidateQueries({ queryKey: ['admin-introductions'] });
    },
  });

  // -------------------------------------------------------------- list
  const [search, setSearch] = useState({ email: '', partner: '' });
  // The e-mail box asks the API once typing pauses, not on every key.
  const [emailQuery, setEmailQuery] = useState('');
  useEffect(() => {
    const t = setTimeout(
      () => setEmailQuery(search.email),
      search.email ? SEARCH_DELAY_MS : 0
    );
    return () => clearTimeout(t);
  }, [search.email]);
  const query = { email: emailQuery, partner: search.partner };
  const list = useQuery({
    queryKey: ['admin-introductions', query],
    queryFn: () => getIntroductions(query),
    placeholderData: keepPreviousData,
  });

  // ------------------------------------------------------------ import
  const [sheet, setSheet] = useState<LegacySheet>('leads');
  const [csv, setCsv] = useState<{ name: string; text: string } | null>(null);
  const [dateOrder, setDateOrder] = useState<'' | 'dmy' | 'mdy'>('');
  const [preview, setPreview] = useState<LegacyImportResult | null>(null);
  const runImport = useMutation({
    mutationFn: (dryRun: boolean) =>
      importLegacySheet({
        sheet,
        csv: csv!.text,
        dryRun,
        dateOrder: dateOrder || undefined,
      }),
    onSuccess: (result) => {
      setPreview(result);
      if (!result.dryRun) {
        queryClient.invalidateQueries({ queryKey: ['admin-introductions'] });
      }
    },
  });

  const canRecord =
    form.email.includes('@') && !!form.partner && !!form.introducedOn;

  return (
    <div>
      <PageHeader
        title="Partners"
        subtitle="The partners with their links and terms, what they brought, and introductions recorded by staff or imported from the old Wix sheets."
      />

      <PartnerReportSection />
      <PartnerRegisterSection />
      <PartnerSourceCheck />

      <section className="mb-10 max-w-3xl">
        <h2 className="mb-2 text-base font-semibold text-gray-900">
          Record an introduction
        </h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="E-mail" htmlFor="intro-email">
            <input
              id="intro-email"
              type="email"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              className={inputClass}
            />
          </Field>
          <Field label="Partner" htmlFor="intro-partner">
            <select
              id="intro-partner"
              value={form.partner}
              onChange={(e) => setForm({ ...form, partner: e.target.value })}
              className={inputClass}
            >
              <option value="">Choose…</option>
              {(register.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="How" htmlFor="intro-channel">
            <select
              id="intro-channel"
              value={form.channel}
              onChange={(e) =>
                setForm({
                  ...form,
                  channel: e.target.value as IntroductionChannel,
                })
              }
              className={inputClass}
            >
              {CHANNELS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Introduced on" htmlFor="intro-date">
            <input
              id="intro-date"
              type="date"
              value={form.introducedOn}
              onChange={(e) =>
                setForm({ ...form, introducedOn: e.target.value })
              }
              className={inputClass}
            />
          </Field>
          <Field
            label="Reference"
            htmlFor="intro-reference"
            hint={
              form.partner === 'allaboutberlin' && form.channel === 'email'
                ? 'Leave empty for the next AAB-E number'
                : 'e.g. the Afarly case ID. Never a surname.'
            }
          >
            <input
              id="intro-reference"
              value={form.reference}
              maxLength={100}
              onChange={(e) => setForm({ ...form, reference: e.target.value })}
              className={inputClass}
            />
          </Field>
          <Field
            label="Placement"
            htmlFor="intro-placement"
            hint="Optional, e.g. aab-email"
          >
            <input
              id="intro-placement"
              value={form.placement}
              maxLength={100}
              onChange={(e) => setForm({ ...form, placement: e.target.value })}
              className={inputClass}
            />
          </Field>
        </div>
        <div className="mt-3">
          <Field
            label="Evidence"
            htmlFor="intro-evidence"
            hint="Where the introduction is documented"
          >
            <input
              id="intro-evidence"
              value={form.evidence}
              maxLength={500}
              onChange={(e) => setForm({ ...form, evidence: e.target.value })}
              className={inputClass}
            />
          </Field>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            disabled={!canRecord || record.isPending}
            onClick={() => record.mutate()}
          >
            Record introduction
          </Button>
          {record.isSuccess && (
            <p className="text-sm text-gray-700">
              Recorded
              {record.data.reference
                ? ` as ${record.data.reference}`
                : ''}. {OUTCOME[record.data.outcome]}
              {record.data.currentPartner
                ? ` (${label(record.data.currentPartner)}); correct it on the claim if needed.`
                : ''}
            </p>
          )}
          {record.isError && (
            <ErrorText error={record.error} fallback="Could not record it" />
          )}
        </div>
      </section>

      <section className="mb-10">
        <h2 className="mb-2 text-base font-semibold text-gray-900">
          Introductions
        </h2>
        <div className="mb-3 flex flex-wrap gap-3">
          <input
            placeholder="Search by e-mail"
            value={search.email}
            onChange={(e) => setSearch({ ...search, email: e.target.value })}
            className={`${inputClass} max-w-xs`}
          />
          <select
            value={search.partner}
            onChange={(e) => setSearch({ ...search, partner: e.target.value })}
            className={`${inputClass} max-w-xs`}
          >
            <option value="">All partners</option>
            {(register.data ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
        {list.isLoading ? (
          <Spinner />
        ) : list.isError ? (
          <ErrorText error={list.error} fallback="Could not load them" />
        ) : !list.data?.length ? (
          <EmptyState title="No introductions yet" />
        ) : (
          <Table minWidth={900}>
            <TableHead>
              <Th>Introduced</Th>
              <Th>E-mail</Th>
              <Th>Partner</Th>
              <Th>Source</Th>
              <Th>Reference</Th>
              <Th>Account</Th>
              <Th>To check</Th>
            </TableHead>
            <TableBody>
              {list.data.map((i) => (
                <tr key={i.id} className="border-t border-gray-100 align-top">
                  <Td>{formatDate(i.introducedAt)}</Td>
                  <Td>{i.email}</Td>
                  <Td>
                    {label(i.partner)}
                    {i.placement ? (
                      <span className="text-gray-400"> · {i.placement}</span>
                    ) : null}
                  </Td>
                  <Td>
                    {i.source === 'legacy_import'
                      ? `Wix sheet (${i.channel === 'legacy_lead' ? 'Leads' : 'guide'})`
                      : (CHANNELS.find(([v]) => v === i.channel)?.[1] ??
                        i.channel)}
                  </Td>
                  <Td>{i.reference ?? '—'}</Td>
                  <Td>
                    {!i.accountId ? (
                      <span className="text-gray-400">none yet</span>
                    ) : i.accountPartner === i.partner ? (
                      'credited'
                    ) : i.accountPartner ? (
                      <span className="text-amber-700">
                        has {label(i.accountPartner)}
                      </span>
                    ) : (
                      'no partner'
                    )}
                  </Td>
                  <Td nowrap={false} className="text-xs text-amber-800">
                    {i.review.join(' · ')}
                  </Td>
                </tr>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      <section className="max-w-3xl">
        <h2 className="mb-1 text-base font-semibold text-gray-900">
          Import a Wix-era sheet
        </h2>
        <p className="mb-3 text-sm text-gray-500">
          Download the tab as CSV (File → Download → .csv) and check it with a
          dry run first. Only rows with partner evidence are kept; nothing is
          e-mailed and nothing is paid. Importing the same file again adds
          nothing.
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Sheet tab" htmlFor="imp-sheet">
            <select
              id="imp-sheet"
              value={sheet}
              onChange={(e) => {
                setSheet(e.target.value as LegacySheet);
                setPreview(null);
              }}
              className={inputClass}
            >
              <option value="leads">Leads</option>
              <option value="v0900">V0900</option>
              <option value="wegzug">Wegzug</option>
            </select>
          </Field>
          <Field label="CSV file" htmlFor="imp-file">
            <input
              id="imp-file"
              type="file"
              accept=".csv,text/csv"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                setPreview(null);
                setCsv(f ? { name: f.name, text: await f.text() } : null);
              }}
              className="block w-full text-sm"
            />
          </Field>
          <Field
            label="Dates like 3/4/2026"
            htmlFor="imp-order"
            hint="Only if the dry run asks"
          >
            <select
              id="imp-order"
              value={dateOrder}
              onChange={(e) => {
                setDateOrder(e.target.value as '' | 'dmy' | 'mdy');
                setPreview(null);
              }}
              className={inputClass}
            >
              <option value="">Detect</option>
              <option value="dmy">day/month/year</option>
              <option value="mdy">month/day/year</option>
            </select>
          </Field>
        </div>
        <div className="mt-3 flex gap-2">
          <Button
            disabled={!csv || runImport.isPending}
            onClick={() => runImport.mutate(true)}
          >
            Dry run
          </Button>
          <Button
            variant="primary"
            disabled={
              !csv ||
              !preview?.dryRun ||
              runImport.isPending ||
              !preview.credited
            }
            onClick={() => runImport.mutate(false)}
          >
            Import
          </Button>
        </div>
        {runImport.isError && (
          <div className="mt-2">
            <ErrorText error={runImport.error} fallback="Import failed" />
          </div>
        )}
        {preview && (
          <div className="mt-4 rounded-md border border-gray-200 p-3 text-sm text-gray-700">
            <p className="font-medium text-gray-900">
              {preview.dryRun ? 'Dry run' : 'Imported'}: {csv?.name}
            </p>
            <p>
              {preview.total} rows · {preview.credited} with partner evidence
              {preview.alreadyImported
                ? ` · ${preview.alreadyImported} already imported`
                : ''}
              {!preview.dryRun ? ` · ${preview.imported} added` : ''}
            </p>
            <p>
              {Object.entries(preview.byPartner)
                .map(([p, n]) => `${label(p)} ${n}`)
                .join(' · ') || 'No partner rows'}
            </p>
            {preview.rows.length > 0 && (
              <details className="mt-1" open={preview.dryRun}>
                <summary className="cursor-pointer text-gray-500">
                  {preview.credited > preview.rows.length
                    ? `First ${preview.rows.length} of ${preview.credited} rows kept`
                    : `${preview.rows.length} rows kept`}
                </summary>
                <div className="mt-2">
                  <Table minWidth={760}>
                    <TableHead>
                      <Th>Row</Th>
                      <Th>Introduced</Th>
                      <Th>E-mail</Th>
                      <Th>Partner</Th>
                      <Th>To check</Th>
                    </TableHead>
                    <TableBody>
                      {preview.rows.map((r) => (
                        <tr
                          key={r.row}
                          className="border-t border-gray-100 align-top"
                        >
                          <Td>{r.row}</Td>
                          <Td>{formatDate(r.introducedAt)}</Td>
                          <Td>{r.email}</Td>
                          <Td>
                            {r.partner ? label(r.partner) : '—'}
                            {r.placement ? (
                              <span className="text-gray-400">
                                {' '}
                                · {r.placement}
                              </span>
                            ) : null}
                          </Td>
                          <Td>
                            {r.alreadyImported && (
                              <span className="block text-gray-400">
                                already imported
                              </span>
                            )}
                            {r.review.map((n) => (
                              <span key={n} className="block text-amber-700">
                                {n}
                              </span>
                            ))}
                            {!r.alreadyImported && !r.review.length && '—'}
                          </Td>
                        </tr>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </details>
            )}
            <p>
              {preview.dryRun ? 'Accounts after an import' : 'Accounts'}:{' '}
              {preview.accounts.applied} credited now,{' '}
              {preview.accounts.replaced} with the partner replaced,{' '}
              {preview.accounts.no_account} without an account yet,{' '}
              {preview.accounts.already_credited} already credited,{' '}
              {preview.accounts.after_order} ordered before the introduction,{' '}
              {preview.accounts.conflict} with another partner.
            </p>
            {preview.claims.length > 0 && (
              <div className="mt-2">
                <p className="font-medium text-gray-900">
                  {preview.dryRun
                    ? 'Claims this import would change or question'
                    : 'Claims this import changed or questioned'}
                </p>
                <Table minWidth={760}>
                  <TableHead>
                    <Th>Row</Th>
                    <Th>E-mail</Th>
                    <Th>Claim</Th>
                    <Th>Partner on the claim</Th>
                    <Th>Partner in the sheet</Th>
                    <Th>Result</Th>
                  </TableHead>
                  <TableBody>
                    {preview.claims.map((c) => (
                      <tr key={c.claimId}>
                        <Td>{c.row}</Td>
                        <Td>{c.email}</Td>
                        <Td>
                          <a
                            href={`/claims/${c.claimId}#partner`}
                            className="underline"
                          >
                            {c.claimId.slice(0, 8)}
                          </a>
                        </Td>
                        <Td>{label(c.from)}</Td>
                        <Td>{label(c.to)}</Td>
                        <Td>{IMPORT_EFFECTS[c.result] ?? c.result}</Td>
                      </tr>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            {preview.skipped.length > 0 && (
              <details className="mt-1">
                <summary className="cursor-pointer text-gray-500">
                  {preview.skipped.length} rows left out
                </summary>
                <ul className="mt-1 text-xs text-gray-500">
                  {Object.entries(
                    preview.skipped.reduce<Record<string, number[]>>(
                      (m, s) => ({
                        ...m,
                        [s.reason]: [...(m[s.reason] ?? []), s.row],
                      }),
                      {}
                    )
                  ).map(([reason, rows]) => (
                    <li key={reason}>
                      {reason}: {rows.length} (rows{' '}
                      {rows.slice(0, 15).join(', ')}
                      {rows.length > 15 ? ' …' : ''})
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
