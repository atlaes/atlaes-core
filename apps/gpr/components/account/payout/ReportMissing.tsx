'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { apiErrorMessage } from '@/lib/account-api';
import type { PayoutState } from '@/lib/payout-api';
import { validateAccountFile } from '../Dropzone';
import { formatFileSize } from '../format';
import { REPORT_COPY as T, REVIEW_COPY } from './copy';
import { Disclosure } from './Disclosure';
import { FormalDeadline } from './FormalDeadline';
import {
  NothingOpen,
  PayoutFrame,
  Question,
  reviewChrome,
} from './PayoutFrame';
import { ReportAcknowledgement } from './ReportAcknowledgement';
import { submitProblem, type UploadRow } from './report-uploads';
import { useReportDraft } from './useReportDraft';
import { useSubmitReport } from './usePayout';

function FileRow({
  row,
  disabled,
  onRetry,
  onRemove,
}: {
  row: UploadRow;
  disabled: boolean;
  onRetry: () => void;
  onRemove: () => void;
}) {
  return (
    <li className="pay-file">
      <span className="pay-file-box">
        <span className="pay-file-name">{row.name}</span>
        {row.status === 'uploading' ? (
          <progress
            className="pay-progressbar"
            max={100}
            value={row.progress}
            aria-label={`Uploading ${row.name}`}
          />
        ) : row.status === 'failed' ? (
          <span className="pay-error" role="alert">
            {row.error || T.uploadFailed}
          </span>
        ) : row.size ? (
          <span className="pay-file-size">{formatFileSize(row.size)}</span>
        ) : null}
      </span>
      {row.status === 'uploaded' ? (
        <span className="pay-chip">{T.uploaded}</span>
      ) : null}
      {row.status === 'failed' && row.file ? (
        <button
          type="button"
          className="pay-link"
          onClick={onRetry}
          disabled={disabled}
        >
          {T.tryAgain}
          <span className="acc-sr-only"> {row.name}</span>
        </button>
      ) : null}
      {row.status !== 'uploading' ? (
        <button
          type="button"
          className="pay-link"
          onClick={onRemove}
          disabled={disabled}
        >
          {T.remove}
          <span className="acc-sr-only"> {row.name}</span>
        </button>
      ) : null}
    </li>
  );
}

/** Figma G03 / G03b · 1a Report a missing period or amount (spec v1.5). */
export function ReportMissing({ data }: { data: PayoutState }) {
  const router = useRouter();
  const submitReport = useSubmitReport();
  const decision = data.decision;
  const draft = useReportDraft(decision?.id ?? null, data.reportDraft);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const releaseOpen = data.release?.status === 'open';
  const chrome = reviewChrome(data);
  const reviewed = !!decision?.reviewOutcome;

  const onwards = reviewed && releaseOpen;
  useEffect(() => {
    if (onwards) router.replace('/account/payout/release');
  }, [onwards, router]);
  if (onwards) return null;

  if (submitted && data.report) {
    return (
      <PayoutFrame {...chrome}>
        <Question title={T.title} />
        <ReportAcknowledgement report={data.report} />
        <p className="pay-body-text">{REVIEW_COPY.nextStepByEmail}</p>
        <Link href="/account" className="pay-cta pay-cta-wide">
          Back to your account
        </Link>
      </PayoutFrame>
    );
  }

  if (!decision || reviewed) {
    return (
      <PayoutFrame {...chrome}>
        <NothingOpen />
      </PayoutFrame>
    );
  }

  const busy = submitReport.isPending;

  const add = (list: FileList | null) => {
    if (!list || busy) return;
    const good: File[] = [];
    const problems: string[] = [];
    for (let i = 0; i < list.length; i++) {
      const p = validateAccountFile(list[i]);
      if (p) problems.push(p);
      else good.push(list[i]);
    }
    setError(problems.length ? problems.join(' ') : null);
    draft.addFiles(good);
  };
  const choose = () => input.current?.click();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const { description, rows, noEvidence } = draft;
    const problem = submitProblem({ description, rows, noEvidence });
    setError(problem);
    if (problem) return;
    draft.stopSaving();
    try {
      await submitReport.mutateAsync({
        decisionId: decision.id,
        description,
        noEvidence,
      });
      if (!releaseOpen) setSubmitted(true);
    } catch (err) {
      draft.resumeSaving();
      setError(apiErrorMessage(err, T.submitFailed));
    }
  };

  return (
    <PayoutFrame {...chrome}>
      <Question title={T.title} />
      <form onSubmit={submit} noValidate className="pay-col">
        <div className="pay-stack-16">
          <label htmlFor="pay-missing" className="pay-h2">
            {T.descriptionLabel}
          </label>
          <textarea
            id="pay-missing"
            className="pay-textarea pay-textarea-short"
            placeholder={T.descriptionPlaceholder}
            value={draft.description}
            maxLength={5000}
            required
            aria-describedby="pay-missing-hint"
            onChange={(e) => draft.setDescription(e.target.value)}
            disabled={busy}
          />
          <p id="pay-missing-hint" className="pay-muted">
            {T.descriptionHint}
          </p>
        </div>

        <div className="pay-stack-16">
          <h2 id="pay-payslips" className="pay-h2">
            {T.uploadTitle}
          </h2>
          <p className="pay-body-text">{T.uploadText}</p>
          <button
            type="button"
            className="pay-drop"
            aria-describedby="pay-payslips"
            data-active={dragging ? 'true' : 'false'}
            onClick={choose}
            disabled={busy}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              add(e.dataTransfer.files);
            }}
          >
            <span className="pay-drop-choose">{T.choose}</span>
            <span className="pay-muted">{T.chooseHint}</span>
          </button>
          <input
            ref={input}
            type="file"
            multiple
            tabIndex={-1}
            aria-hidden="true"
            accept=".pdf,.jpg,.jpeg,.png"
            className="acc-sr-only"
            onChange={(e) => {
              add(e.target.files);
              e.target.value = '';
            }}
          />
          {draft.rows.length ? (
            <>
              <ul className="pay-files" aria-label={T.uploadTitle}>
                {draft.rows.map((row) => (
                  <FileRow
                    key={row.key}
                    row={row}
                    disabled={busy}
                    onRetry={() => draft.retry(row.key)}
                    onRemove={() => {
                      setError(null);
                      draft
                        .remove(row.key)
                        .catch((e) =>
                          setError(apiErrorMessage(e, T.removeFailed))
                        );
                    }}
                  />
                ))}
              </ul>
              <button
                type="button"
                className="pay-link"
                onClick={choose}
                disabled={busy}
              >
                {T.addMore}
              </button>
            </>
          ) : null}
        </div>

        <Disclosure
          id="pay-no-payslips"
          title={T.noPayslips}
          defaultOpen={draft.noEvidence}
        >
          <div className="pay-nopayslips">
            <p>{T.exempt}</p>
            <p>{T.askEmployer}</p>
            <button
              type="button"
              className="pay-secondary"
              onClick={choose}
              disabled={busy}
            >
              {T.otherRecord}
            </button>
            <label className="pay-confirm">
              <input
                type="checkbox"
                checked={draft.noEvidence}
                disabled={busy || draft.hasUploaded}
                onChange={(e) => draft.setNoEvidence(e.target.checked)}
              />
              <span>{T.noEvidence}</span>
            </label>
            <p className="pay-muted">{T.noEvidenceNote}</p>
          </div>
        </Disclosure>

        <FormalDeadline decision={decision} />

        {draft.saveFailed ? (
          <p className="pay-muted" role="status">
            {T.draftNotSaved}
          </p>
        ) : null}
        {error ? (
          <p className="pay-error" role="alert">
            {error}
          </p>
        ) : null}

        <div className="pay-actions">
          <button
            type="submit"
            className="pay-cta pay-cta-wide"
            disabled={busy}
          >
            {busy ? 'Submitting…' : releaseOpen ? T.submit : T.submitOnly}
          </button>
          <Link
            href="/account/payout/review"
            className="pay-link pay-link-center"
          >
            {T.back}
          </Link>
        </div>
      </form>
    </PayoutFrame>
  );
}
