'use client';

import React, { useState, useEffect, useRef } from 'react';
import { Upload, FileText, Info } from 'lucide-react';
import ClaimsStepContainer from '../ClaimsStepContainer';
import DocumentUpload from '../DocumentUpload';
import { employersUpdate } from '../form-state';
import { isNotRecognised, uploadErrorMessage } from '@/lib/upload-check';
import {
  useClaimQuery,
  useClaimDocumentsQuery,
  useUpdateClaimMutation,
  useCompleteStepMutation,
  useUploadDocumentMutation,
  useRemoveDocumentMutation,
} from '@/lib/queries/claims-queries';
import { useClaimsStore } from '@/lib/stores/claims-store';
import { AbmeldungMethod } from '@/lib/claims-api';
import { apiErrorMessage } from '@/lib/api';
import { useGooglePlacesAutocomplete } from '@/hooks/useGooglePlacesAutocomplete';

type MethodChoice = 'upload' | 'manual' | null;

interface FormData {
  streetAddress: string;
  city: string;
  postalCode: string;
  moveOutDate: string;
}

interface LastAddressInGermanyProps {
  claimId: string;
}

/** Today in the client's own time zone (YYYY-MM-DD). */
function localToday(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export default function LastAddressInGermany({
  claimId,
}: LastAddressInGermanyProps) {
  const { data: claim } = useClaimQuery(claimId);
  const { data: documents } = useClaimDocumentsQuery(claimId);
  const updateMutation = useUpdateClaimMutation();
  const completeMutation = useCompleteStepMutation();
  const uploadMutation = useUploadDocumentMutation();
  const removeMutation = useRemoveDocumentMutation();
  const { goToNextStep } = useClaimsStore();

  // Determine initial method choice from saved data
  const getInitialMethodChoice = (): MethodChoice => {
    if (claim?.abmeldungMethod === 'uploaded') return 'upload';
    if (claim?.abmeldungMethod === 'manual') return 'manual';
    return null;
  };

  const [methodChoice, setMethodChoice] = useState<MethodChoice>(null);

  const [formData, setFormData] = useState<FormData>({
    streetAddress: '',
    city: '',
    postalCode: '',
    moveOutDate: '',
  });

  // Optional employers, see EMPLOYERS below. Null while the server does not
  // know the list: then nothing is sent. As one text, so that loading the
  // same claim again does not reset what was typed.
  const [employers, setEmployers] = useState<string[] | null>(null);
  const storedEmployers = claim?.employerNames?.join('\n');
  useEffect(() => {
    if (storedEmployers !== undefined)
      setEmployers(storedEmployers.split('\n'));
  }, [storedEmployers]);

  const [errors, setErrors] = useState<Partial<FormData>>({});
  const [touched, setTouched] = useState<
    Partial<Record<keyof FormData, boolean>>
  >({});
  const [uploadError, setUploadError] = useState<string | null>(null);
  // Shown above the fields when the certificate could not be read fully.
  const [ocrNotice, setOcrNotice] = useState<string | null>(null);

  // Google Places suggestions on the street field, German addresses only.
  // The field only exists after "Enter manually"; the hook's callback ref
  // attaches whenever it mounts. Plain text field without a Maps key.
  const streetRef = useRef<HTMLInputElement>(null);
  const attachStreet = useGooglePlacesAutocomplete(streetRef, {
    country: 'DE',
    onPlaceSelected: (place) => {
      setFormData((prev) => ({
        ...prev,
        streetAddress: place.streetAndNumber,
        city: place.city,
        postalCode: place.postalCode,
      }));
      setErrors((prev) => ({
        ...prev,
        streetAddress: undefined,
        city: undefined,
        postalCode: undefined,
      }));
    },
  });

  // Initialize from claim data
  useEffect(() => {
    if (claim) {
      setMethodChoice(getInitialMethodChoice());
      setFormData({
        streetAddress: claim.lastGermanAddress?.streetAddress || '',
        city: claim.lastGermanAddress?.city || '',
        postalCode: claim.lastGermanAddress?.postalCode || '',
        moveOutDate: claim.moveOutDate ? claim.moveOutDate.split('T')[0] : '',
      });
    }
  }, [claim]);

  // Find existing abmeldung document
  const abmeldungDoc = documents?.find(
    (doc) => doc.documentRole === 'abmeldung'
  );

  const handleChange = (field: keyof FormData, value: string) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
    if (errors[field]) {
      setErrors((prev) => ({ ...prev, [field]: undefined }));
    }
  };

  const handleBlur = (field: keyof FormData) => {
    setTouched((prev) => ({ ...prev, [field]: true }));
  };

  // F2 O06b: the certificate fills the address and move-out date, which the
  // client then checks. A field OCR could not read keeps what was there.
  const handleUploadAbmeldung = async (
    file: File,
    manualVerification = false
  ) => {
    setUploadError(null);
    setOcrNotice(null);
    try {
      const result = await uploadMutation.mutateAsync({
        claimId,
        file,
        role: 'abmeldung',
        manualVerification,
      });
      const ocr = result.abmeldungOcr;
      if (ocr) {
        setFormData((prev) => ({
          streetAddress: ocr.streetAddress || prev.streetAddress,
          city: ocr.city || prev.city,
          postalCode: ocr.postalCode || prev.postalCode,
          moveOutDate: ocr.moveOutDate || prev.moveOutDate,
        }));
        setErrors({});
        if (
          !ocr.streetAddress ||
          !ocr.postalCode ||
          !ocr.city ||
          !ocr.moveOutDate
        ) {
          setOcrNotice(
            'We could not read every detail from your certificate. Please fill in the missing fields.'
          );
        }
      } else {
        setOcrNotice(
          result.ocrError ||
            'We could not read your certificate automatically. Please enter the details below.'
        );
      }
    } catch (error) {
      if (!isNotRecognised(error)) setUploadError(uploadErrorMessage(error));
      throw error;
    }
  };

  // Detaches the file from the claim (DELETE /claims/:id/documents/:docId).
  const handleRemoveAbmeldung = async () => {
    if (!abmeldungDoc) return;
    setUploadError(null);
    setOcrNotice(null);
    try {
      await removeMutation.mutateAsync({
        claimId,
        documentId: abmeldungDoc.documentId,
      });
    } catch (error) {
      setUploadError(apiErrorMessage(error, 'Could not remove the file'));
    }
  };

  const validate = (): boolean => {
    const newErrors: Partial<FormData> = {};

    if (!formData.streetAddress.trim()) {
      newErrors.streetAddress = 'Street address is required';
    }
    if (!formData.city.trim()) {
      newErrors.city = 'City is required';
    }
    if (!formData.postalCode.trim()) {
      newErrors.postalCode = 'Postal code is required';
    }
    if (!formData.moveOutDate) {
      newErrors.moveOutDate = 'Move-out date is required';
    } else if (formData.moveOutDate > localToday()) {
      // Phone date pickers ignore `max`; the form never submits natively.
      newErrors.moveOutDate = 'Please enter a date that has passed';
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleContinue = async () => {
    if (!methodChoice) return;

    // For upload, check that document exists
    if (methodChoice === 'upload' && !abmeldungDoc) {
      setUploadError('Please upload your deregistration certificate');
      return;
    }

    // Both paths save the address and move-out date: the pack needs them.
    setTouched({
      streetAddress: true,
      city: true,
      postalCode: true,
      moveOutDate: true,
    });
    if (!validate()) return;

    // Map methodChoice to AbmeldungMethod
    const abmeldungMethod: AbmeldungMethod =
      methodChoice === 'upload' ? 'uploaded' : 'manual';

    await updateMutation.mutateAsync({
      claimId,
      data: {
        lastGermanAddress: {
          streetAddress: formData.streetAddress.trim(),
          city: formData.city.trim(),
          postalCode: formData.postalCode.trim(),
        },
        moveOutDate: formData.moveOutDate,
        abmeldungMethod,
        ...employersUpdate(employers),
      },
    });

    await completeMutation.mutateAsync({
      claimId,
      stepName: 'lastAddressInGermany',
    });
    goToNextStep();
  };

  const isSubmitting = updateMutation.isPending || completeMutation.isPending;

  // Determine if we can continue based on method choice
  const addressComplete = !!(
    formData.streetAddress.trim() &&
    formData.city.trim() &&
    formData.postalCode.trim() &&
    formData.moveOutDate
  );
  const canContinue = (() => {
    if (!methodChoice || isSubmitting) return false;
    if (methodChoice === 'upload') return !!abmeldungDoc && addressComplete;
    return addressComplete;
  })();

  // Shared by both paths: filled from the certificate (O06b) or typed (O06c).
  const addressFields = (
    <form className="claims-form" onSubmit={(e) => e.preventDefault()}>
      <div className="claims-form-group">
        <label htmlFor="streetAddress" className="claims-label">
          Street and house number
        </label>
        <input
          ref={attachStreet}
          type="text"
          id="streetAddress"
          autoComplete="off"
          value={formData.streetAddress}
          onChange={(e) => handleChange('streetAddress', e.target.value)}
          onBlur={() => handleBlur('streetAddress')}
          placeholder="e.g., Hauptstraße 123"
          className={`claims-input ${touched.streetAddress && errors.streetAddress ? 'error' : ''}`}
          disabled={isSubmitting}
        />
        {touched.streetAddress && errors.streetAddress && (
          <span className="claims-error-text">{errors.streetAddress}</span>
        )}
      </div>

      <div className="claims-form-row">
        <div className="claims-form-group">
          <label htmlFor="city" className="claims-label">
            City
          </label>
          <input
            type="text"
            id="city"
            value={formData.city}
            onChange={(e) => handleChange('city', e.target.value)}
            onBlur={() => handleBlur('city')}
            placeholder="e.g., Berlin"
            className={`claims-input ${touched.city && errors.city ? 'error' : ''}`}
            disabled={isSubmitting}
          />
          {touched.city && errors.city && (
            <span className="claims-error-text">{errors.city}</span>
          )}
        </div>

        <div className="claims-form-group">
          <label htmlFor="postalCode" className="claims-label">
            Postcode
          </label>
          <input
            type="text"
            id="postalCode"
            value={formData.postalCode}
            onChange={(e) => handleChange('postalCode', e.target.value)}
            onBlur={() => handleBlur('postalCode')}
            placeholder="e.g., 10115"
            className={`claims-input ${touched.postalCode && errors.postalCode ? 'error' : ''}`}
            maxLength={5}
            disabled={isSubmitting}
          />
          {touched.postalCode && errors.postalCode && (
            <span className="claims-error-text">{errors.postalCode}</span>
          )}
        </div>
      </div>

      <div className="claims-form-group">
        <label htmlFor="moveOutDate" className="claims-label">
          Date you moved out
        </label>
        <input
          type="date"
          id="moveOutDate"
          value={formData.moveOutDate}
          onChange={(e) => handleChange('moveOutDate', e.target.value)}
          onBlur={() => handleBlur('moveOutDate')}
          className={`claims-input ${touched.moveOutDate && errors.moveOutDate ? 'error' : ''}`}
          max={localToday()}
          disabled={isSubmitting}
        />
        {touched.moveOutDate && errors.moveOutDate && (
          <span className="claims-error-text">{errors.moveOutDate}</span>
        )}
      </div>
    </form>
  );

  return (
    <ClaimsStepContainer
      claimId={claimId}
      stepName="lastAddressInGermany"
      title="What was your last address in Germany?"
      description="If you have your German deregistration certificate (Abmeldebestätigung), we can use it to fill in your address and move-out date."
      canContinue={canContinue}
      onContinue={handleContinue}
      continueText={
        methodChoice === 'upload' && abmeldungDoc
          ? 'Confirm and continue'
          : undefined
      }
    >
      <div className="claims-type-options">
        {/* Upload option */}
        <button
          type="button"
          onClick={() => setMethodChoice('upload')}
          className={`claims-type-card ${methodChoice === 'upload' ? 'selected' : ''}`}
          disabled={isSubmitting}
        >
          <div className="claims-type-card-icon">
            <Upload className="w-5 h-5" />
          </div>
          <span className="claims-type-card-text">
            I have my deregistration certificate
          </span>
        </button>

        {/* Manual entry option */}
        <button
          type="button"
          onClick={() => setMethodChoice('manual')}
          className={`claims-type-card ${methodChoice === 'manual' ? 'selected' : ''}`}
          disabled={isSubmitting}
        >
          <div className="claims-type-card-icon">
            <FileText className="w-5 h-5" />
          </div>
          <span className="claims-type-card-text">
            I deregistered but don’t have the certificate
          </span>
        </button>
      </div>

      {/* Show upload zone when "Upload" is selected */}
      {methodChoice === 'upload' && (
        <div className="claims-method-content">
          <p className="claims-method-description">
            The German Pension Office requires the deregistration certificate
            ('Abmeldung') to verify that you permanently left Germany.
          </p>
          <DocumentUpload
            document="your deregistration certificate"
            label="Upload Abmeldung certificate"
            helperText="PDF, JPG, PNG"
            accept=".pdf,.jpg,.jpeg,.png"
            maxSizeMB={10}
            currentFile={
              abmeldungDoc?.fileName
                ? { name: abmeldungDoc.fileName, url: abmeldungDoc.fileUrl }
                : null
            }
            onUpload={handleUploadAbmeldung}
            onRemove={handleRemoveAbmeldung}
            isUploading={uploadMutation.isPending}
            disabled={removeMutation.isPending}
            error={uploadError || undefined}
          />
          {/* F2 O06b: what the certificate says, editable, then confirmed */}
          {abmeldungDoc && (
            <>
              {ocrNotice && (
                <div className="claims-info-box">
                  <Info className="w-5 h-5 text-blue-500" />
                  <p>{ocrNotice}</p>
                </div>
              )}
              {addressFields}
              <p className="claims-method-description">
                Do the address and move-out date match your certificate?
              </p>
            </>
          )}
        </div>
      )}

      {/* F2 O06c: deregistered without the certificate, typed by hand */}
      {methodChoice === 'manual' && (
        <div className="claims-method-content">
          {addressFields}
          <p className="claims-method-description">
            You can continue without uploading the certificate. If the pension
            office later asks for proof, we’ll let you know.
          </p>
        </div>
      )}

      {/* EMPLOYERS (handover v1.2 ch. 10): the merge of the employers lane
          puts this line here; the state and the save are ready.
          {methodChoice && <EmployersField value={employers ?? ['']} onChange={setEmployers} disabled={isSubmitting} />} */}
    </ClaimsStepContainer>
  );
}
