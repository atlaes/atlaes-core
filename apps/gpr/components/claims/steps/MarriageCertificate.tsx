'use client';

import React, { useEffect, useState } from 'react';
import { Calendar, Info } from 'lucide-react';
import ClaimsStepContainer from '../ClaimsStepContainer';
import UploadZone from '../UploadZone';
import { useClaimsStore } from '@/lib/stores/claims-store';
import {
  useClaimQuery,
  useClaimDocumentsQuery,
  useUploadDocumentMutation,
  useUpdateClaimMutation,
  useCompleteStepMutation,
  getDocumentByRole,
} from '@/lib/queries/claims-queries';
import { normalizeDateToISO } from './PassportUpload';
import { issueDateError } from '@/lib/survivor';

/**
 * Surviving spouse, marriage certificate (Figma F2 S06/S06b): upload, then
 * the date this copy was issued — read from the certificate when possible,
 * always editable. Replacing the file asks for the date again.
 */
export default function MarriageCertificate({ claimId }: { claimId: string }) {
  const { data: claim } = useClaimQuery(claimId);
  const { data: documents } = useClaimDocumentsQuery(claimId);
  const uploadMutation = useUploadDocumentMutation();
  const updateMutation = useUpdateClaimMutation();
  const completeMutation = useCompleteStepMutation();
  const { goToNextStep } = useClaimsStore();

  const certificateDoc = getDocumentByRole(documents, 'marriage_certificate');
  const dateOfDeath = claim?.lateSpouse?.dateOfDeath ?? null;

  const [replacing, setReplacing] = useState(false);
  const [issueDate, setIssueDate] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (claim && !loaded) {
      setIssueDate(claim.marriageCertificateIssueDate ?? '');
      setLoaded(true);
    }
  }, [claim, loaded]);

  const upload = async (file: File, manualVerification: boolean) => {
    const result = await uploadMutation.mutateAsync({
      claimId,
      file,
      role: 'marriage_certificate',
      manualVerification,
    });
    // A new file means a new date: what was read, or empty to type.
    const read = normalizeDateToISO(result.marriageCertificateOcr?.issueDate);
    setIssueDate(read);
    await updateMutation.mutateAsync({
      claimId,
      data: { marriageCertificateIssueDate: read || null },
    });
    setNotice(
      read
        ? null
        : result.ocrError ||
            'We could not read the date of issue. Please enter it below.'
    );
    setReplacing(false);
  };

  const iso = normalizeDateToISO(issueDate);
  const error = issueDateError(iso, dateOfDeath);
  const today = new Date().toISOString().slice(0, 10);
  const isSubmitting = updateMutation.isPending || completeMutation.isPending;
  const canContinue =
    !!certificateDoc &&
    /^\d{4}-\d{2}-\d{2}$/.test(iso) &&
    iso <= today &&
    !!dateOfDeath &&
    !error &&
    !isSubmitting;

  const handleContinue = async () => {
    await updateMutation.mutateAsync({
      claimId,
      data: { marriageCertificateIssueDate: iso },
    });
    await completeMutation.mutateAsync({
      claimId,
      stepName: 'marriageCertificate',
    });
    goToNextStep();
  };

  if (!certificateDoc || replacing) {
    return (
      <ClaimsStepContainer
        claimId={claimId}
        stepName="marriageCertificate"
        title="Upload your marriage certificate"
        description="Please upload a copy of your marriage certificate that was issued after your spouse’s death."
        canContinue={!!certificateDoc}
        onBack={replacing ? () => setReplacing(false) : undefined}
        onContinue={() => setReplacing(false)}
      >
        <UploadZone
          document="your marriage certificate"
          buttonText="Upload marriage certificate"
          uploading={uploadMutation.isPending || updateMutation.isPending}
          onFile={upload}
        />
      </ClaimsStepContainer>
    );
  }

  return (
    <ClaimsStepContainer
      claimId={claimId}
      stepName="marriageCertificate"
      title="Check the date of issue"
      description="The German Pension Office needs a copy of your marriage certificate issued after your spouse’s death."
      canContinue={canContinue}
      onContinue={handleContinue}
      continueText={isSubmitting ? 'Saving...' : 'Confirm and continue'}
    >
      <div className="claims-passport-form">
        {notice && (
          <div className="claims-info-box">
            <Info className="w-5 h-5 text-blue-500" />
            <p>{notice}</p>
          </div>
        )}
        <p className="claims-form-label">
          Marriage certificate: {certificateDoc.fileName ?? 'uploaded'} ·{' '}
          <button
            type="button"
            className="claims-link"
            onClick={() => setReplacing(true)}
          >
            Replace
          </button>
        </p>
        <div className="claims-form-group">
          <label className="claims-form-label" htmlFor="mcIssue">
            Date of issue
          </label>
          <div className="claims-form-input-with-icon">
            <input
              id="mcIssue"
              type="date"
              className="claims-form-input"
              value={issueDate}
              max={today}
              onChange={(e) => setIssueDate(e.target.value)}
            />
            <Calendar className="claims-form-input-icon" />
          </div>
          <span className="claims-help-text">
            The date the registry office issued this copy, usually next to the
            stamp or signature. Not your wedding date.
          </span>
          {error && <span className="claims-form-error">{error}</span>}
          {!dateOfDeath && (
            <span className="claims-form-error">
              Please add your late spouse’s date of death first.
            </span>
          )}
        </div>
      </div>
    </ClaimsStepContainer>
  );
}
