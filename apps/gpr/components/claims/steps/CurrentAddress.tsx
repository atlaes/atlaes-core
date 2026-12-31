'use client';

import React, { useState, useEffect, useRef } from 'react';
import ClaimsStepContainer from '../ClaimsStepContainer';
import {
  IntakeWarnings,
  LocalPensionQuestion,
  useIntakeChecks,
} from '../IntakeChecks';
import {
  asksLocalPensionFor,
  intakeApi,
  knownLocalPension,
} from '@/lib/intake-checks';
import type { LocalPensionAnswer } from '@/lib/eligibility-rules';
import { useClaimQuery, useUpdateClaimMutation, useCompleteStepMutation } from '@/lib/queries/claims-queries';
import { useClaimsStore } from '@/lib/stores/claims-store';
import { COUNTRY_OPTIONS } from '@/content/offices';
import { suggest, useClaimPrefill } from '@/lib/claim-prefill';
import { useGooglePlacesAutocomplete } from '@/hooks/useGooglePlacesAutocomplete';

// Full ISO list shared with the eligibility widgets (codes stored as before).
const COUNTRIES = COUNTRY_OPTIONS;

interface FormData {
  addressLine1: string;
  addressLine2: string;
  city: string;
  postalCode: string;
  country: string;
}

interface CurrentAddressProps {
  claimId: string;
}

export default function CurrentAddress({ claimId }: CurrentAddressProps) {
  const { data: claim } = useClaimQuery(claimId);
  const updateMutation = useUpdateClaimMutation();
  const completeMutation = useCompleteStepMutation();
  const { goToNextStep } = useClaimsStore();
  const intake = useIntakeChecks(claimId, 'currentAddress');
  // Chosen here, per country; before that the answer the server knows.
  const [pension, setPension] = useState<
    Partial<Record<string, LocalPensionAnswer>>
  >({});

  const [formData, setFormData] = useState<FormData>({
    addressLine1: '',
    addressLine2: '',
    city: '',
    postalCode: '',
    country: '',
  });

  const [errors, setErrors] = useState<Partial<FormData>>({});
  const [touched, setTouched] = useState<Partial<Record<keyof FormData, boolean>>>({});

  // Google Places suggestions on address line 1. Picking one fills line 1,
  // city, postal code and country; line 2 (apartment etc.) stays as typed.
  // Without NEXT_PUBLIC_GOOGLE_MAPS_API_KEY this is a plain text field.
  const countryEdited = useRef(false);
  const line1Ref = useRef<HTMLInputElement>(null);
  const attachLine1 = useGooglePlacesAutocomplete(line1Ref, {
    onPlaceSelected: (place) => {
      const known = COUNTRIES.some((c) => c.code === place.countryCode);
      if (known) countryEdited.current = true;
      setFormData((prev) => ({
        ...prev,
        addressLine1: place.streetAndNumber,
        city: place.city,
        postalCode: place.postalCode,
        country: known ? place.countryCode : prev.country,
      }));
      setErrors({});
      intake.changed('addressLine1', ...(known ? ['country'] : []));
    },
  });

  // Initialize form from claim data
  useEffect(() => {
    if (claim?.currentAddress) {
      setFormData({
        addressLine1: claim.currentAddress.addressLine1 || '',
        addressLine2: claim.currentAddress.addressLine2 || '',
        city: claim.currentAddress.city || '',
        postalCode: claim.currentAddress.postalCode || '',
        country: claim.currentAddress.country || '',
      });
    }
  }, [claim?.currentAddress]);

  // Country of residence from the eligibility check, while it is empty.
  const prefill = useClaimPrefill(claim);
  useEffect(() => {
    const known = COUNTRIES.some((c) => c.code === prefill?.currentCountry);
    const edited = countryEdited.current;
    if (known)
      setFormData((prev) =>
        suggest(prev, 'country', prefill?.currentCountry, edited)
      );
  }, [claim?.currentAddress, prefill]);

  // Validate form
  const validate = (): boolean => {
    const newErrors: Partial<FormData> = {};

    if (!formData.country) {
      newErrors.country = 'Country is required';
    }
    if (!formData.addressLine1.trim()) {
      newErrors.addressLine1 = 'Address is required';
    }
    if (!formData.city.trim()) {
      newErrors.city = 'City is required';
    }
    if (!formData.postalCode.trim()) {
      newErrors.postalCode = 'Postal code is required';
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleChange = (field: keyof FormData, value: string) => {
    if (field === 'country') countryEdited.current = true;
    setFormData((prev) => ({ ...prev, [field]: value }));
    intake.changed(field);
    // Clear error when user starts typing
    if (errors[field]) {
      setErrors((prev) => ({ ...prev, [field]: undefined }));
    }
  };

  const handleBlur = (field: keyof FormData) => {
    setTouched((prev) => ({ ...prev, [field]: true }));
  };

  const asksPension = asksLocalPensionFor(intake.view, formData.country);
  const pensionAnswer =
    pension[formData.country] ??
    knownLocalPension(intake.view, formData.country);

  const handleContinue = async () => {
    // Mark all fields as touched
    setTouched({
      addressLine1: true,
      addressLine2: true,
      city: true,
      postalCode: true,
      country: true,
    });

    if (!validate()) return;

    await updateMutation.mutateAsync({
      claimId,
      data: {
        currentAddress: {
          addressLine1: formData.addressLine1,
          addressLine2: formData.addressLine2,
          city: formData.city,
          postalCode: formData.postalCode,
          country: formData.country,
        },
      },
    });
    if (asksPension && pensionAnswer)
      await intakeApi.saveLocalPension(claimId, formData.country, pensionAnswer);
    if (!(await intake.mayGoOn())) return;
    await completeMutation.mutateAsync({ claimId, stepName: 'currentAddress' });
    goToNextStep();
  };

  const isSubmitting = updateMutation.isPending || completeMutation.isPending;

  const isValid = Boolean(
    formData.country &&
    formData.addressLine1.trim() &&
    formData.city.trim() &&
    formData.postalCode.trim() &&
    (!asksPension || pensionAnswer)
  );

  return (
    <ClaimsStepContainer
      claimId={claimId}
      stepName="currentAddress"
      title="Current address"
      description="This address is required by the German Pension Office."
      canContinue={isValid && !isSubmitting}
      onContinue={handleContinue}
    >
      <form className="claims-form" onSubmit={(e) => e.preventDefault()}>
        <div className="claims-form-group">
          <label htmlFor="addressLine1" className="claims-label">
            Address line 1
          </label>
          <input
            ref={attachLine1}
            type="text"
            id="addressLine1"
            autoComplete="off"
            value={formData.addressLine1}
            onChange={(e) => handleChange('addressLine1', e.target.value)}
            onBlur={() => handleBlur('addressLine1')}
            placeholder="Street Address"
            className={`claims-input ${touched.addressLine1 && errors.addressLine1 ? 'error' : ''}`}
            disabled={isSubmitting}
          />
          {touched.addressLine1 && errors.addressLine1 && (
            <span className="claims-error-text">{errors.addressLine1}</span>
          )}
        </div>

        <div className="claims-form-group">
          <label htmlFor="addressLine2" className="claims-label">
            Address line 2 (optional)
          </label>
          <input
            type="text"
            id="addressLine2"
            value={formData.addressLine2}
            onChange={(e) => handleChange('addressLine2', e.target.value)}
            onBlur={() => handleBlur('addressLine2')}
            placeholder="Apartment, suite, etc."
            className="claims-input"
            disabled={isSubmitting}
          />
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
              placeholder="City"
              className={`claims-input ${touched.city && errors.city ? 'error' : ''}`}
              disabled={isSubmitting}
            />
            {touched.city && errors.city && (
              <span className="claims-error-text">{errors.city}</span>
            )}
          </div>

          <div className="claims-form-group">
            <label htmlFor="postalCode" className="claims-label">
              Postal code
            </label>
            <input
              type="text"
              id="postalCode"
              value={formData.postalCode}
              onChange={(e) => handleChange('postalCode', e.target.value)}
              onBlur={() => handleBlur('postalCode')}
              placeholder="Postal code"
              className={`claims-input ${touched.postalCode && errors.postalCode ? 'error' : ''}`}
              disabled={isSubmitting}
            />
            {touched.postalCode && errors.postalCode && (
              <span className="claims-error-text">{errors.postalCode}</span>
            )}
          </div>
        </div>

        <div className="claims-form-group">
          <label htmlFor="country" className="claims-label">
            Country
          </label>
          <select
            id="country"
            value={formData.country}
            onChange={(e) => handleChange('country', e.target.value)}
            onBlur={() => handleBlur('country')}
            className={`claims-select ${touched.country && errors.country ? 'error' : ''}`}
            disabled={isSubmitting}
          >
            <option value="">Select Country</option>
            {COUNTRIES.map((country) => (
              <option key={country.code} value={country.code}>
                {country.name}
              </option>
            ))}
          </select>
          {touched.country && errors.country && (
            <span className="claims-error-text">{errors.country}</span>
          )}
        </div>
        {asksPension && (
          <LocalPensionQuestion
            country={formData.country}
            value={pensionAnswer}
            onChange={(answer) => {
              setPension((p) => ({ ...p, [formData.country]: answer }));
              intake.changed('localPension');
            }}
            disabled={isSubmitting}
          />
        )}
        <IntakeWarnings warnings={intake.shown} />
      </form>
    </ClaimsStepContainer>
  );
}
