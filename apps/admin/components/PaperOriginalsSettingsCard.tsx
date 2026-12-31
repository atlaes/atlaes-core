'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type OpsSetting,
  type PaperOriginalsSetting,
} from '@/lib/ops-settings-api';
import {
  getGuide,
  getGuideFile,
  uploadGuide,
  withdrawGuide,
  type GuideStatus,
} from '@/lib/paper-originals-api';
import { addressLines, flowText } from '@/lib/paper-originals-rules';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  formatDate,
  inputClass,
} from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];
const GUIDE_KEY = ['paper-originals-guide'];

/** Settings → two forms signed by hand and posted to the law firm (GPR). */
export function PaperOriginalsSettingsCard() {
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const guide = useQuery({ queryKey: GUIDE_KEY, queryFn: getGuide });
  const setting = settings.data?.find((s) => s.key === 'paper_originals');
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Paper originals (GPR)
      </h2>
      <p className="mt-1 text-sm text-gray-500">
        Some pension offices need the power of attorney and the payment
        declaration signed by hand. The client posts both to the law firm. This
        counts for orders from the start day on; for an older order, staff
        decide on the claim page.
      </p>
      {guide.data && (
        <p className="mt-2 text-sm font-medium text-gray-900" role="status">
          {flowText(guide.data.flow)}
        </p>
      )}
      <div className="mt-3 space-y-6">
        {settings.isLoading ? (
          <Spinner />
        ) : settings.isError || !setting ? (
          <ErrorText
            error={settings.error}
            fallback="Could not load the setting"
          />
        ) : (
          <OriginalsForm key={setting.updatedAt} setting={setting} />
        )}
        {guide.isError ? (
          <ErrorText error={guide.error} fallback="Could not load the guide" />
        ) : (
          guide.data && <GuideForm guide={guide.data.guide} />
        )}
      </div>
    </section>
  );
}

function OriginalsForm({ setting }: { setting: OpsSetting }) {
  const queryClient = useQueryClient();
  const current = setting.value as PaperOriginalsSetting;
  const [address, setAddress] = useState(current.firmAddress.join('\n'));
  const [startsOn, setStartsOn] = useState(current.startsOn ?? '');
  const [mailFrom, setMailFrom] = useState(current.receiptMailFrom ?? '');
  const save = useMutation({
    mutationFn: () =>
      saveOpsSetting('paper_originals', {
        firmAddress: addressLines(address),
        startsOn: startsOn || null,
        receiptMailFrom: mailFrom || null,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: GUIDE_KEY });
      return queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <Field
        label="Postal address of the law firm"
        htmlFor="originals-address"
        hint="One line each, checked with the law firm. Clients post their originals to this address."
      >
        <textarea
          id="originals-address"
          rows={4}
          className={inputClass}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
        />
      </Field>
      <Field
        label="Start day"
        htmlFor="originals-start"
        hint="Orders from this day on. Empty = off."
      >
        <input
          id="originals-start"
          type="date"
          className={inputClass}
          value={startsOn}
          onChange={(e) => setStartsOn(e.target.value)}
        />
      </Field>
      <Field
        label="Confirm the receipt to the client by e-mail from"
        htmlFor="originals-mail"
        hint="Once per claim, for receipts recorded from this day on. Empty = no e-mail is sent."
      >
        <input
          id="originals-mail"
          type="date"
          className={inputClass}
          value={mailFrom}
          onChange={(e) => setMailFrom(e.target.value)}
        />
      </Field>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
      <p className="text-xs text-gray-500">
        {setting.updatedAt
          ? `Changed ${formatDate(setting.updatedAt, true)}${setting.updatedByEmail ? ` by ${setting.updatedByEmail}` : ''}`
          : 'Not set yet'}
      </p>
      <Button type="submit" size="sm" disabled={save.isPending}>
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>
    </form>
  );
}

function GuideForm({ guide }: { guide: GuideStatus['guide'] }) {
  const queryClient = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [approval, setApproval] = useState('');
  const done = () => queryClient.invalidateQueries({ queryKey: GUIDE_KEY });
  const upload = useMutation({
    mutationFn: () => uploadGuide(file!, approval.trim()),
    onSuccess: () => {
      setFile(null);
      setApproval('');
      return done();
    },
  });
  const withdraw = useMutation({ mutationFn: withdrawGuide, onSuccess: done });
  const open = useMutation({
    mutationFn: getGuideFile,
    onSuccess: (blob) => {
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
  });
  const error = upload.error ?? withdraw.error ?? open.error;
  return (
    <form
      className="space-y-3 border-t border-gray-200 pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (file && approval.trim()) upload.mutate();
      }}
    >
      <h3 className="text-sm font-medium text-gray-900">
        Guide for the client
      </h3>
      {guide ? (
        <div className="space-y-2 text-sm text-gray-700">
          <p>
            {guide.fileName}, uploaded {formatDate(guide.uploadedAt, true)}.
            Approval: {guide.approval}
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={open.isPending}
              onClick={() => open.mutate()}
            >
              Open
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={withdraw.isPending}
              onClick={() => withdraw.mutate()}
            >
              Withdraw
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-sm text-gray-700">No guide on file.</p>
      )}
      <Field
        label={guide ? 'Replace it with (PDF)' : 'Approved guide (PDF)'}
        htmlFor="originals-guide"
      >
        <input
          key={guide?.uploadedAt}
          id="originals-guide"
          type="file"
          accept="application/pdf"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
      </Field>
      <Field label="Who approved it, and when?" htmlFor="originals-approval">
        <input
          id="originals-approval"
          className={inputClass}
          maxLength={300}
          value={approval}
          onChange={(e) => setApproval(e.target.value)}
        />
      </Field>
      {!!error && <ErrorText error={error} fallback="That did not work" />}
      <Button
        type="submit"
        size="sm"
        disabled={!file || !approval.trim() || upload.isPending}
      >
        {upload.isPending ? 'Uploading…' : 'Upload'}
      </Button>
    </form>
  );
}
