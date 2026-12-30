'use client';

import React, { useState } from 'react';
import { Upload } from 'lucide-react';
import { isNotRecognised, uploadErrorMessage } from '@/lib/upload-check';
import ManualCheckNotice from './ManualCheckNotice';

const VALID_TYPES = ['application/pdf', 'image/jpeg', 'image/jpg', 'image/png'];

/**
 * Drag-and-drop file box shared by the survivor upload screens (same look
 * as the passport upload). Checks type and size before calling onFile;
 * errors thrown by onFile are shown under the box.
 */
export default function UploadZone({
  document,
  buttonText,
  uploading,
  onFile,
}: {
  /** "your passport", for the text when the check does not recognise it. */
  document: string;
  buttonText: string;
  uploading: boolean;
  /** `manualVerification`: keep the file although it was not recognised. */
  onFile: (file: File, manualVerification: boolean) => Promise<void>;
}) {
  const [error, setError] = useState<string | null>(null);
  // Not recognised: kept here so the client can send the same file again.
  const [refused, setRefused] = useState<File | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);

  const handle = async (file: File | undefined, manualVerification = false) => {
    if (!file) return;
    if (!VALID_TYPES.includes(file.type)) {
      setError('Please upload a PDF, JPG, or PNG file');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError('File size must be less than 10MB');
      return;
    }
    setError(null);
    try {
      await onFile(file, manualVerification);
      setRefused(null);
    } catch (err) {
      if (isNotRecognised(err)) setRefused(file);
      else setError(uploadErrorMessage(err));
    }
  };

  if (refused)
    return (
      <ManualCheckNotice
        document={document}
        busy={uploading}
        error={error}
        onFile={(file) => void handle(file)}
        onProceed={() => void handle(refused, true)}
      />
    );

  return (
    <div
      className={`claims-upload-zone ${isDragOver ? 'drag-over' : ''}`}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragOver(false);
        void handle(e.dataTransfer.files[0]);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
    >
      <div className="claims-upload-zone-content">
        <Upload className="claims-upload-icon" />
        <p className="claims-upload-text">
          Choose a file or drag & drop it here
        </p>
        <p className="claims-upload-formats">PDF, JPG or PNG</p>
        <label className="claims-upload-btn">
          <input
            type="file"
            accept=".pdf,.jpg,.jpeg,.png"
            onChange={(e) => {
              void handle(e.target.files?.[0]);
              e.target.value = '';
            }}
            disabled={uploading}
            hidden
          />
          {uploading ? 'Uploading...' : buttonText}
        </label>
      </div>
      {error && <p className="claims-upload-error">{error}</p>}
    </div>
  );
}
