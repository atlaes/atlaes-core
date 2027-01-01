'use client';

import { useState, type FormEvent } from 'react';
import { apiErrorMessage } from '@/lib/account-api';
import {
  askForHelp,
  sendCheckFiles,
  type OtherRefunds,
} from '@/lib/other-refunds-api';
import { Dropzone } from '@/components/account/Dropzone';
import { Button, Card } from '@/components/account/primitives';
import { useOtherRefundsAction } from './useOtherRefunds';

/** Documents, or a question without a payslip. Starts or adds to a check. */
export function CheckForm({
  claimId,
  data,
  checkId = null,
  help: startWithHelp = false,
  onSent,
}: {
  claimId: string;
  data: OtherRefunds;
  checkId?: string | null;
  help?: boolean;
  onSent: () => void;
}) {
  const [help, setHelp] = useState(startWithHelp);
  const [files, setFiles] = useState<File[]>([]);
  const [message, setMessage] = useState('');
  const [employer, setEmployer] = useState(
    data.checks.length ? '' : (data.employers[0] ?? '')
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const send = useOtherRefundsAction(onSent);
  const id = checkId ?? 'new';
  const busy = send.isPending;
  const { email } = data;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const missing = help
      ? !message.trim() && 'Please tell us what you remember.'
      : !files.length && 'Please add a document first.';
    setFormError(missing || null);
    if (missing) return;
    const ask = { employer, checkId };
    send.mutate(() =>
      help
        ? askForHelp(claimId, ask, message.trim())
        : sendCheckFiles(claimId, ask, files)
    );
  };
  return (
    <form onSubmit={submit} noValidate className="acc-form">
      {checkId ? null : (
        <div className="acc-field">
          <label htmlFor="refund-employer" className="acc-label">
            Former employer <span className="acc-label-opt">(optional)</span>
          </label>
          <input
            id="refund-employer"
            list="refund-employers"
            maxLength={255}
            value={employer}
            disabled={busy}
            onChange={(e) => setEmployer(e.target.value)}
            className="acc-input"
          />
          <datalist id="refund-employers">
            {data.employers.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </div>
      )}
      {help ? (
        <>
          <Card title={data.help.title} as="h3" size="sm">
            <p>{data.help.intro}</p>
            <p>{data.help.statement}</p>
            {email ? (
              <>
                <p>{data.help.email}</p>
                <p className="acc-tl-title">{email.subject}</p>
                <p style={{ whiteSpace: 'pre-line' }}>{email.body}</p>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(`${email.subject}\n\n${email.body}`)
                      .then(
                        () => setCopied(true),
                        () => setCopied(false)
                      )
                  }
                >
                  {copied ? 'Copied' : 'Copy e-mail'}
                </Button>
              </>
            ) : null}
            <p>{data.help.team}</p>
          </Card>
          <div className="acc-field">
            <label htmlFor={`refund-message-${id}`} className="acc-label">
              What do you remember?
            </label>
            <textarea
              id={`refund-message-${id}`}
              rows={4}
              maxLength={2000}
              value={message}
              disabled={busy}
              onChange={(e) => setMessage(e.target.value)}
              className="acc-input"
            />
          </div>
        </>
      ) : (
        <div className="acc-field">
          <span className="acc-label">
            German payslip, pension statement or letter from the provider
          </span>
          <Dropzone
            files={files}
            onChange={setFiles}
            disabled={busy}
            multiple
            label="Drag your documents here or choose files"
            id={`refund-files-${id}`}
          />
        </div>
      )}
      {formError || send.isError ? (
        <p role="alert" className="acc-error">
          {formError ||
            apiErrorMessage(
              send.error,
              'This did not go through. Please try again.'
            )}
        </p>
      ) : null}
      <div className="acc-actions">
        <Button type="submit" disabled={busy}>
          {busy ? 'Sending…' : 'Send to us'}
        </Button>
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => {
            setHelp(!help);
            setFormError(null);
          }}
        >
          {help ? 'Upload documents instead' : data.text.noPayslip}
        </Button>
      </div>
    </form>
  );
}
