'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  findTestData,
  getTestDataLog,
  previewTestData,
  removeTestData,
  type Selection,
  type TestDataHit,
  type TestDataPreview,
} from '@/lib/test-data-api';
import {
  TEST_DATA_BLOCKERS,
  TEST_DATA_PHRASE,
  TEST_DATA_WARNINGS,
  isEmpty,
  removalBlock,
  subjectText,
  tableName,
  toggled,
  total,
} from '@/lib/test-data-rules';
import { PRIVACY_KEY } from '@/lib/privacy-api';
import {
  DeletionSwitch,
  useDeletionSettings,
} from '@/components/RetentionDeletion';
import { nameOf, useRefreshPrivacy } from '@/components/PrivacyRequestsCard';
import {
  Button,
  EmptyState,
  ErrorText,
  Field,
  Spinner,
  formatDate,
  inputClass,
} from '@/components/ui';

const NONE: Selection = { claimIds: [], userIds: [] };

/** Managers: select test claims or accounts, look at the list, delete. */
export function TestDataPanel() {
  const refresh = useRefreshPrivacy();
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [selection, setSelection] = useState<Selection>(NONE);
  const found = useQuery({
    queryKey: [...PRIVACY_KEY, 'test-data', q],
    queryFn: () => findTestData(q),
    enabled: q.length >= 3,
  });
  const log = useQuery({
    queryKey: [...PRIVACY_KEY, 'test-data-log'],
    queryFn: getTestDataLog,
  });
  const preview = useMutation({ mutationFn: previewTestData });
  const select = (s: Selection) => {
    setSelection(s);
    // What was shown is no longer what is selected.
    preview.reset();
  };
  const n = selection.claimIds.length + selection.userIds.length;
  return (
    <div className="space-y-6">
      <p className="rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-900">
        For test claims and test accounts only, after the management agreed.
        Look at the list first; nothing is deleted before you confirm it. Copies
        in Lexware, at the law firm, the letter service and the bank stay there.
        What could be a real client is always refused: a real e-mail address, a
        signature, an invoice, a payment, a download by the law firm or a
        posting date.
      </p>
      <DeletionSwitch kind="test_data" />
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          // Who is selected has to be visible.
          select(NONE);
          setQ(typed.trim());
        }}
      >
        <Field label="E-mail, name or claim number" htmlFor="test-data-search">
          <input
            id="test-data-search"
            className={inputClass}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </Field>
        <Button type="submit" disabled={typed.trim().length < 3}>
          Search
        </Button>
      </form>
      {found.isError && (
        <ErrorText error={found.error} fallback="Could not search" />
      )}
      {found.isLoading && <Spinner />}
      {found.data && !found.data.length && (
        <EmptyState title="No client found" />
      )}
      {found.data?.map((u) => (
        <Hit key={u.userId} hit={u} selection={selection} onSelect={select} />
      ))}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="primary"
          disabled={isEmpty(selection) || preview.isPending}
          onClick={() => preview.mutate(selection)}
        >
          Show what would be deleted ({n} selected)
        </Button>
        {!isEmpty(selection) && (
          <Button variant="ghost" onClick={() => select(NONE)}>
            Clear selection
          </Button>
        )}
      </div>
      {preview.isError && (
        <ErrorText error={preview.error} fallback="Could not make the list" />
      )}
      {preview.data && (
        <Removal
          key={preview.data.fingerprint}
          selection={selection}
          preview={preview.data}
          onDone={() => {
            select(NONE);
            refresh();
          }}
        />
      )}
      {!!log.data?.length && (
        <section className="space-y-1 text-sm">
          <h2 className="font-semibold text-gray-900">Removed so far</h2>
          {log.data.map((l) => (
            <div key={l.id}>
              <p>
                {formatDate(l.at, true)}, {nameOf(l.by)}: {total(l.counts)}{' '}
                records, {l.files} files
                {l.filesWaiting > 0 &&
                  `. ${l.filesWaiting} files still to be deleted, see above`}
              </p>
              <ul className="list-disc break-all pl-5 text-xs text-gray-600">
                {l.subjects.map((s) => (
                  <li key={s.id}>{subjectText(s)}</li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

function Hit({
  hit: u,
  selection,
  onSelect,
}: {
  hit: TestDataHit;
  selection: Selection;
  onSelect: (s: Selection) => void;
}) {
  const whole = selection.userIds.includes(u.userId);
  return (
    <fieldset className="space-y-1 rounded-md border border-gray-200 bg-white p-3 text-sm">
      <legend className="sr-only">{u.email}</legend>
      <label className="flex items-start gap-2 font-medium">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={whole}
          onChange={() =>
            onSelect({
              // Its claims go with the account.
              claimIds: selection.claimIds.filter(
                (id) => !u.claims.some((c) => c.id === id)
              ),
              userIds: toggled(selection.userIds, u.userId),
            })
          }
        />
        <span>
          Account with everything in it: {u.name ?? 'No name'}, {u.email}
          {u.createdAt ? `, since ${formatDate(u.createdAt)}` : ''}
        </span>
      </label>
      {u.claims.map((c) => (
        <label key={c.id} className="ml-6 flex items-start gap-2">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={whole || selection.claimIds.includes(c.id)}
            disabled={whole || !c.gpr}
            onChange={() =>
              onSelect({
                ...selection,
                claimIds: toggled(selection.claimIds, c.id),
              })
            }
          />
          <span>
            Claim {c.id.slice(0, 8)}, {c.status.replace(/_/g, ' ')}
            {c.createdAt ? `, ${formatDate(c.createdAt)}` : ''}
            {!c.gpr && ' (CompanyPension)'}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function Removal({
  selection,
  preview: p,
  onDone,
}: {
  selection: Selection;
  preview: TestDataPreview;
  onDone: () => void;
}) {
  const settings = useDeletionSettings();
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const remove = useMutation({
    mutationFn: () =>
      removeTestData({
        ...selection,
        fingerprint: p.fingerprint,
        confirm: typed.trim(),
        reason: reason.trim(),
      }),
    onSuccess: onDone,
  });
  const live = settings.data?.testData.on ?? false;
  const block = removalBlock(live, p, typed, reason);
  return (
    <section className="space-y-3 rounded-md border border-gray-200 bg-white p-3 text-sm">
      <h2 className="font-semibold text-gray-900">
        This would be deleted for good
      </h2>
      <ul className="list-disc pl-5">
        {p.accounts.map((a) => (
          <li key={a.id}>
            Account {a.name ?? ''} {a.email}
          </li>
        ))}
        {p.claims.map((c) => (
          <li key={c.id}>
            Claim {c.id.slice(0, 8)}, {c.name ?? 'no name'},{' '}
            {c.status.replace(/_/g, ' ')}
          </li>
        ))}
        {p.invoices.map((i, at) => (
          <li key={i.number ?? at}>
            Invoice {i.number ?? 'without number'}, {i.amount} EUR, {i.status}
            {i.inLexware && ' (stays in Lexware)'}
          </li>
        ))}
        <li>{p.files} stored files</li>
        <li>
          {total(p.counts)} records:{' '}
          {Object.entries(p.counts)
            .map(([t, n]) => `${tableName(t)} ${n}`)
            .join(', ')}
        </li>
      </ul>
      {p.blockers.map((b) => (
        <p key={b} className="font-medium text-red-700">
          {TEST_DATA_BLOCKERS[b] ?? b}
        </p>
      ))}
      {p.warnings.map((w) => (
        <p key={w} className="text-amber-800">
          {TEST_DATA_WARNINGS[w] ?? w}
        </p>
      ))}
      {!p.blockers.length && live && (
        <>
          <Field
            label="Who agreed that this is test data"
            htmlFor="test-data-reason"
            hint="No names of clients."
          >
            <input
              id="test-data-reason"
              maxLength={1000}
              className={inputClass}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <Field label={`Type ${TEST_DATA_PHRASE}`} htmlFor="test-data-confirm">
            <input
              id="test-data-confirm"
              autoComplete="off"
              className={inputClass}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
          </Field>
        </>
      )}
      {block && <p className="text-gray-600">{block}</p>}
      {!p.blockers.length && (
        <Button
          variant="danger"
          disabled={!!block || remove.isPending}
          onClick={() => remove.mutate()}
        >
          Delete for good
        </Button>
      )}
      {remove.isError && (
        <ErrorText error={remove.error} fallback="Nothing was deleted" />
      )}
    </section>
  );
}
