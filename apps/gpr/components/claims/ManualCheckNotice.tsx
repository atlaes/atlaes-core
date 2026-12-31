'use client';

import { manualCheckCopy } from '@/lib/upload-check';

/** The choice after an upload the automatic check did not recognise. */
export default function ManualCheckNotice({
  document,
  accept = '.pdf,.jpg,.jpeg,.png',
  busy,
  error,
  reason,
  onFile,
  onProceed,
}: {
  /** "your passport" */
  document: string;
  accept?: string;
  busy: boolean;
  error?: string | null;
  /** What the file is instead, when the check could name it. */
  reason?: string | null;
  onFile: (file: File) => void;
  /** Sends the same file again, to be checked by our team. */
  onProceed: () => void;
}) {
  const copy = manualCheckCopy(document);
  return (
    <div className="claims-warning-box" role="alert">
      <div>
        <h4>{copy.title}</h4>
        <p>{reason || copy.hint}</p>
        <p>{copy.choice}</p>
        <div className="claims-substep-nav">
          <label className="claims-btn claims-btn-secondary">
            <input
              type="file"
              accept={accept}
              disabled={busy}
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) onFile(file);
              }}
            />
            {copy.again}
          </label>
          <button
            type="button"
            className="claims-btn claims-btn-primary"
            disabled={busy}
            onClick={onProceed}
          >
            {busy ? 'Uploading...' : copy.proceed}
          </button>
        </div>
        {error && <p className="claims-upload-error">{error}</p>}
      </div>
    </div>
  );
}
