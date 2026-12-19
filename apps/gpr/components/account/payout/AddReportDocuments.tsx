'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiErrorMessage } from '@/lib/account-api';
import type { PayoutState } from '@/lib/payout-api';
import { Dropzone } from '../Dropzone';
import { formatFileSize } from '../format';
import { ACK_COPY, DOCUMENTS_COPY as T } from './copy';
import { Footer, NothingOpen, PayoutFrame, Question } from './PayoutFrame';
import { ReportAcknowledgement } from './ReportAcknowledgement';
import { useAddReportDocuments } from './usePayout';

/** "Add documents" to a submitted report; available after the payout too. */
export function AddReportDocuments({ data }: { data: PayoutState }) {
  const router = useRouter();
  const add = useAddReportDocuments();
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const report = data.report;

  if (!report) {
    return (
      <PayoutFrame title={ACK_COPY.add}>
        <NothingOpen />
      </PayoutFrame>
    );
  }

  const submit = async () => {
    setError(null);
    if (!files.length) {
      setError(T.choose);
      return;
    }
    try {
      await add.mutateAsync({ reportId: report.id, files });
      setFiles([]);
      setSent(true);
    } catch (e) {
      setError(apiErrorMessage(e, T.failed));
    }
  };

  return (
    <PayoutFrame title={ACK_COPY.add}>
      <Question title={ACK_COPY.add} lead={T.lead} />
      {sent ? (
        <div className="pay-ok" role="status">
          <span className="pay-ok-tick" aria-hidden="true">
            ✓
          </span>
          <p>{T.sent}</p>
        </div>
      ) : (
        <ReportAcknowledgement report={report} link={false} />
      )}

      <section className="pay-stack-10" aria-labelledby="pay-your-report">
        <h2 id="pay-your-report" className="pay-h2">
          {T.yourReport}
        </h2>
        <p className="pay-quote">{report.description}</p>
        {report.files.map((f) => (
          <div className="pay-file" key={f.id}>
            <span className="pay-file-name">{f.name}</span>
            {f.size ? (
              <span className="pay-file-size">{formatFileSize(f.size)}</span>
            ) : null}
          </div>
        ))}
      </section>

      <Dropzone
        id="pay-report-documents"
        label={T.drop}
        multiple
        files={files}
        onChange={(next) => {
          setFiles(next);
          setSent(false);
        }}
        disabled={add.isPending}
      />
      {error ? (
        <p className="pay-error" role="alert">
          {error}
        </p>
      ) : null}
      {sent && !files.length ? (
        <Footer
          backHref="/account"
          cta="Back to your account"
          onCta={() => router.push('/account')}
        />
      ) : (
        <Footer
          backHref="/account"
          cta={add.isPending ? 'Sending…' : T.send}
          onCta={() => void submit()}
          disabled={add.isPending}
        />
      )}
    </PayoutFrame>
  );
}
