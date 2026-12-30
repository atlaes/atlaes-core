'use client';

import React, { useEffect, useState } from 'react';
import { Calendar, CheckCircle2, ChevronDown, Info } from 'lucide-react';
import ClaimsStepContainer from '../ClaimsStepContainer';
import UploadZone from '../UploadZone';
import { EmployersField } from '../EmployersField';
import { employersUpdate } from '../form-state';
import { useClaimsStore } from '@/lib/stores/claims-store';
import {
  useClaimQuery,
  useClaimDocumentsQuery,
  useUploadDocumentMutation,
  useUpdateClaimMutation,
  useCompleteStepMutation,
  useIncompleteStepMutation,
  getDocumentByRole,
} from '@/lib/queries/claims-queries';
import type { ClaimDocument, LateSpouseDetails } from '@/lib/claims-api';
import { normalizeDateToISO } from './PassportUpload';

/**
 * Surviving spouse, the late spouse (Figma F2 S02–S03b; Johannes'
 * handover 17 Dec 2026): intro checklist → death certificate → late
 * spouse's passport → one screen to confirm their details. What OCR reads
 * only fills empty fields; the client confirms or corrects everything.
 * The late spouse's passport is stored as its own document
 * (deceased_passport), never as the client's.
 */
type SubStep = 'intro' | 'certificate' | 'passport' | 'details';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

type Form = Required<
  Omit<LateSpouseDetails, 'causeUnknown' | 'deathFromAccident' | 'gender'>
> & {
  gender: '' | 'male' | 'female' | 'other';
  causeUnknown: boolean;
  deathFromAccident: boolean | null;
};

const EMPTY: Form = {
  firstName: '',
  lastName: '',
  birthName: '',
  formerNames: '',
  dateOfBirth: '',
  placeOfBirth: '',
  nationality: '',
  gender: '',
  dateOfDeath: '',
  causeOfDeath: '',
  causeUnknown: false,
  deathFromAccident: null,
  svNummer: '',
};

function fromClaim(ls: LateSpouseDetails | null | undefined): Form {
  return {
    ...EMPTY,
    ...Object.fromEntries(
      Object.entries(ls ?? {}).filter(([, v]) => v !== undefined && v !== null)
    ),
    deathFromAccident:
      typeof ls?.deathFromAccident === 'boolean' ? ls.deathFromAccident : null,
  } as Form;
}

/** Fill only the empty fields: never overwrite what is there. */
function fillEmpty(
  form: Form,
  read: Partial<Record<keyof Form, string>>
): Form {
  const next = { ...form };
  for (const [key, value] of Object.entries(read) as [keyof Form, string][]) {
    if (!value) continue;
    if (next[key] === '' || next[key] === undefined) {
      (next as Record<string, unknown>)[key] = value;
    }
  }
  return next;
}

/** The payload for PUT /claims/:id (blank fields left out). */
export function lateSpousePayload(form: Form): LateSpouseDetails {
  const text = (v: string) => v.trim() || undefined;
  const date = (v: string) => normalizeDateToISO(v) || undefined;
  return {
    firstName: text(form.firstName),
    lastName: text(form.lastName),
    birthName: text(form.birthName),
    formerNames: text(form.formerNames),
    dateOfBirth: date(form.dateOfBirth),
    placeOfBirth: text(form.placeOfBirth),
    nationality: text(form.nationality),
    gender: form.gender || undefined,
    dateOfDeath: date(form.dateOfDeath),
    causeOfDeath: form.causeUnknown ? undefined : text(form.causeOfDeath),
    causeUnknown: form.causeUnknown,
    deathFromAccident: form.deathFromAccident,
    svNummer: text(form.svNummer),
  };
}

function FileRow({
  label,
  doc,
  onReplace,
}: {
  label: string;
  doc: ClaimDocument | undefined;
  onReplace: () => void;
}) {
  return (
    <p className="claims-form-label">
      {label}: {doc?.fileName ?? 'uploaded'} ·{' '}
      <button type="button" className="claims-link" onClick={onReplace}>
        Replace
      </button>
    </p>
  );
}

export default function LateSpouse({ claimId }: { claimId: string }) {
  const { data: claim } = useClaimQuery(claimId);
  const { data: documents } = useClaimDocumentsQuery(claimId);
  const uploadMutation = useUploadDocumentMutation();
  const updateMutation = useUpdateClaimMutation();
  const completeMutation = useCompleteStepMutation();
  const incompleteMutation = useIncompleteStepMutation();
  const { goToNextStep } = useClaimsStore();

  const certificateDoc = getDocumentByRole(documents, 'death_certificate');
  const passportDoc = getDocumentByRole(documents, 'deceased_passport');

  const [subStep, setSubStep] = useState<SubStep>('intro');
  // Set while the client replaces one file from the details screen.
  const [replacing, setReplacing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const [previousSurname, setPreviousSurname] = useState(false);
  const [showNumberGuide, setShowNumberGuide] = useState(false);

  // The late spouse's employers, optional. Null while the server does not
  // know the list: then nothing is sent. As one text, so that loading the
  // same claim again does not reset what was typed.
  const [employers, setEmployers] = useState<string[] | null>(null);
  const storedEmployers = claim?.employerNames?.join('\n');
  useEffect(() => {
    if (storedEmployers !== undefined)
      setEmployers(storedEmployers.split('\n'));
  }, [storedEmployers]);

  useEffect(() => {
    if (claim && !loaded) {
      const f = fromClaim(claim.lateSpouse);
      setForm(f);
      setPreviousSurname(!!(f.birthName || f.formerNames));
      setLoaded(true);
    }
  }, [claim, loaded]);

  // Coming back to a step with both files on record: straight to details.
  useEffect(() => {
    if (
      subStep === 'intro' &&
      !replacing &&
      certificateDoc &&
      passportDoc &&
      claim?.completedSteps?.lateSpouse
    ) {
      setSubStep('details');
    }
  }, [subStep, replacing, certificateDoc, passportDoc, claim?.completedSteps]);

  const set = <K extends keyof Form>(key: K, value: Form[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  // Save what was read at once, so a reload keeps it.
  const saveDraft = async (next: Form) => {
    setForm(next);
    await updateMutation.mutateAsync({
      claimId,
      data: { lateSpouse: lateSpousePayload(next) },
    });
  };

  // Back from an upload screen: to the details when replacing a file.
  const backFrom = (previous: SubStep) => {
    if (replacing) {
      setReplacing(false);
      setSubStep('details');
    } else {
      setSubStep(previous);
    }
  };

  const afterUpload = (next: SubStep) => {
    if (replacing) {
      setReplacing(false);
      setSubStep('details');
    } else {
      setSubStep(next);
    }
  };

  const uploadCertificate = async (file: File, manualVerification: boolean) => {
    const result = await uploadMutation.mutateAsync({
      claimId,
      file,
      role: 'death_certificate',
      manualVerification,
    });
    const read = result.deathCertificateOcr;
    if (read) {
      const next = fillEmpty(form, {
        firstName: read.firstName,
        lastName: read.lastName,
        birthName: read.birthName,
        dateOfBirth: normalizeDateToISO(read.dateOfBirth),
        placeOfBirth: read.placeOfBirth,
        dateOfDeath: normalizeDateToISO(read.dateOfDeath),
        causeOfDeath: read.causeOfDeath,
      });
      if (next.birthName) setPreviousSurname(true);
      await saveDraft(next);
      setNotice(null);
    } else {
      setNotice(
        result.ocrError ||
          'We could not read the certificate automatically. Please enter the details yourself.'
      );
    }
    afterUpload('passport');
  };

  const uploadPassport = async (file: File, manualVerification: boolean) => {
    const result = await uploadMutation.mutateAsync({
      claimId,
      file,
      role: 'deceased_passport',
      manualVerification,
    });
    const read = result.ocr;
    if (read) {
      const gender = ['male', 'female', 'other'].includes(read.gender)
        ? read.gender
        : '';
      await saveDraft(
        fillEmpty(form, {
          firstName: read.firstName,
          lastName: read.lastName,
          dateOfBirth: normalizeDateToISO(read.dateOfBirth),
          placeOfBirth: read.placeOfBirth,
          nationality: read.nationality,
          gender,
        })
      );
    } else if (result.ocrError) {
      setNotice(result.ocrError);
    }
    afterUpload('details');
  };

  const handleSubmit = async () => {
    await updateMutation.mutateAsync({
      claimId,
      data: {
        lateSpouse: lateSpousePayload({
          ...form,
          birthName: previousSurname ? form.birthName : '',
          formerNames: previousSurname ? form.formerNames : '',
        }),
        ...employersUpdate(employers),
      },
    });
    // A changed date of death rechecks the marriage certificate's issue
    // date: the client confirms it again (handover 17 Dec 2026, §06).
    const issued = claim?.marriageCertificateIssueDate;
    const dod = normalizeDateToISO(form.dateOfDeath);
    if (
      claim?.completedSteps?.marriageCertificate &&
      (!issued || issued <= dod)
    ) {
      await incompleteMutation.mutateAsync({
        claimId,
        stepName: 'marriageCertificate',
      });
    }
    await completeMutation.mutateAsync({ claimId, stepName: 'lateSpouse' });
    goToNextStep();
  };

  const isUploading = uploadMutation.isPending;
  const isSubmitting = updateMutation.isPending || completeMutation.isPending;
  const today = new Date().toISOString().slice(0, 10);
  const dob = normalizeDateToISO(form.dateOfBirth);
  const dod = normalizeDateToISO(form.dateOfDeath);
  const deathDateError =
    dod && dod > today
      ? 'The date of death cannot be in the future.'
      : dod && dob && dod < dob
        ? 'The date of death cannot be before the date of birth.'
        : null;
  const canSubmit =
    !!certificateDoc &&
    !!passportDoc &&
    !!form.firstName.trim() &&
    !!form.lastName.trim() &&
    ISO_DATE.test(dob) &&
    !!form.placeOfBirth.trim() &&
    !!form.nationality.trim() &&
    !!form.gender &&
    ISO_DATE.test(dod) &&
    !deathDateError &&
    (form.causeUnknown || !!form.causeOfDeath.trim()) &&
    form.deathFromAccident !== null &&
    (!previousSurname || !!form.birthName.trim());

  if (subStep === 'intro') {
    return (
      <ClaimsStepContainer
        claimId={claimId}
        stepName="lateSpouse"
        title="Claiming as a surviving spouse"
        description="Before you start, please have these documents ready."
        onContinue={() =>
          setSubStep(certificateDoc ? 'passport' : 'certificate')
        }
        continueText="Start with the death certificate"
      >
        <ul className="claims-checklist">
          {[
            'Your late spouse’s passport',
            'Their death certificate',
            'Your own passport',
          ].map((item) => (
            <li key={item}>
              <CheckCircle2 className="w-4 h-4" /> {item}
            </li>
          ))}
          <li>
            <CheckCircle2 className="w-4 h-4" />
            <span>
              Your marriage certificate,{' '}
              <strong>issued after your spouse’s death</strong>
            </span>
          </li>
        </ul>
        <p className="claims-help-text">
          We fill in most details from your documents. You check and correct
          them before you continue.
        </p>
        <p className="claims-help-text">
          <strong>Can I finish later?</strong> Yes. Your progress is saved, so
          you can return at any time.
        </p>
      </ClaimsStepContainer>
    );
  }

  if (subStep === 'certificate') {
    return (
      <ClaimsStepContainer
        claimId={claimId}
        stepName="lateSpouse"
        title="Upload the death certificate"
        description="Please upload a clear photo or scan of the entire certificate."
        canContinue={!!certificateDoc}
        onBack={() => backFrom('intro')}
        onContinue={() => setSubStep(replacing ? 'details' : 'passport')}
      >
        <UploadZone
          document="the death certificate"
          buttonText="Upload death certificate"
          uploading={isUploading}
          onFile={uploadCertificate}
        />
      </ClaimsStepContainer>
    );
  }

  if (subStep === 'passport') {
    return (
      <ClaimsStepContainer
        claimId={claimId}
        stepName="lateSpouse"
        title="Upload your late spouse’s passport"
        description="Please upload a clear photo or scan of the page showing your late spouse’s photo and personal details."
        canContinue={!!passportDoc}
        onBack={() => backFrom('certificate')}
        onContinue={() => setSubStep('details')}
        continueText="Continue to my late spouse’s details"
      >
        <UploadZone
          document="your late spouse’s passport"
          buttonText="Upload passport"
          uploading={isUploading}
          onFile={uploadPassport}
        />
      </ClaimsStepContainer>
    );
  }

  return (
    <ClaimsStepContainer
      claimId={claimId}
      stepName="lateSpouse"
      title="Confirm your late spouse’s details"
      description="Please check the details we’ve filled in from your late spouse’s passport and death certificate. Correct anything we’ve read incorrectly."
      canContinue={canSubmit && !isSubmitting}
      onBack={() => setSubStep('passport')}
      onContinue={handleSubmit}
      continueText={isSubmitting ? 'Saving...' : 'Confirm and continue'}
    >
      <div className="claims-passport-form">
        {notice && (
          <div className="claims-info-box">
            <Info className="w-5 h-5 text-blue-500" />
            <p>{notice}</p>
          </div>
        )}
        <FileRow
          label="Death certificate"
          doc={certificateDoc}
          onReplace={() => {
            setReplacing(true);
            setSubStep('certificate');
          }}
        />
        <FileRow
          label="Late spouse’s passport"
          doc={passportDoc}
          onReplace={() => {
            setReplacing(true);
            setSubStep('passport');
          }}
        />

        <h3 className="claims-section-title">Personal details</h3>
        <div className="claims-form-row">
          <div className="claims-form-group">
            <label className="claims-form-label" htmlFor="lsFirst">
              Given names
            </label>
            <input
              id="lsFirst"
              className="claims-form-input"
              value={form.firstName}
              maxLength={100}
              onChange={(e) => set('firstName', e.target.value)}
            />
          </div>
          <div className="claims-form-group">
            <label className="claims-form-label" htmlFor="lsLast">
              Family name
            </label>
            <input
              id="lsLast"
              className="claims-form-input"
              value={form.lastName}
              maxLength={100}
              onChange={(e) => set('lastName', e.target.value)}
            />
          </div>
        </div>

        <div className="claims-form-group">
          <label className="claims-checkbox-label">
            <input
              type="checkbox"
              checked={previousSurname}
              onChange={(e) => setPreviousSurname(e.target.checked)}
              className="claims-checkbox"
            />
            <div className="claims-checkbox-custom">
              {previousSurname && (
                <svg className="claims-checkbox-check" viewBox="0 0 12 12">
                  <path
                    d="M10 3L4.5 8.5L2 6"
                    stroke="currentColor"
                    strokeWidth="2"
                    fill="none"
                  />
                </svg>
              )}
            </div>
            <span className="claims-checkbox-text">
              My late spouse previously used a different surname
            </span>
          </label>
        </div>
        {previousSurname && (
          <div style={{ paddingLeft: '2rem' }}>
            <div className="claims-form-group">
              <label className="claims-form-label" htmlFor="lsBirthName">
                Surname at birth
              </label>
              <input
                id="lsBirthName"
                className="claims-form-input"
                value={form.birthName}
                maxLength={255}
                onChange={(e) => set('birthName', e.target.value)}
              />
            </div>
            <div className="claims-form-group">
              <label className="claims-form-label" htmlFor="lsFormer">
                Other previous surnames (optional)
              </label>
              <input
                id="lsFormer"
                className="claims-form-input"
                value={form.formerNames}
                maxLength={255}
                onChange={(e) => set('formerNames', e.target.value)}
              />
            </div>
          </div>
        )}

        <div className="claims-form-row">
          <div className="claims-form-group">
            <label className="claims-form-label" htmlFor="lsNat">
              Nationality
            </label>
            <input
              id="lsNat"
              className="claims-form-input"
              value={form.nationality}
              maxLength={100}
              onChange={(e) => set('nationality', e.target.value)}
            />
          </div>
          <div className="claims-form-group">
            <label className="claims-form-label" htmlFor="lsGender">
              Gender
            </label>
            <div className="claims-form-select-wrapper">
              <select
                id="lsGender"
                className="claims-form-select"
                value={form.gender}
                onChange={(e) =>
                  set('gender', e.target.value as Form['gender'])
                }
              >
                <option value="">Gender</option>
                <option value="male">Male</option>
                <option value="female">Female</option>
                <option value="other">Other</option>
              </select>
              <ChevronDown className="claims-form-select-icon" />
            </div>
          </div>
        </div>

        <div className="claims-form-row">
          <div className="claims-form-group">
            <label className="claims-form-label" htmlFor="lsDob">
              Date of birth
            </label>
            <div className="claims-form-input-with-icon">
              <input
                id="lsDob"
                type="date"
                className="claims-form-input"
                value={form.dateOfBirth}
                onChange={(e) => set('dateOfBirth', e.target.value)}
              />
              <Calendar className="claims-form-input-icon" />
            </div>
          </div>
          <div className="claims-form-group">
            <label className="claims-form-label" htmlFor="lsPob">
              Place of birth
            </label>
            <input
              id="lsPob"
              className="claims-form-input"
              value={form.placeOfBirth}
              maxLength={100}
              onChange={(e) => set('placeOfBirth', e.target.value)}
            />
          </div>
        </div>

        <h3 className="claims-section-title">Details of death</h3>
        <div className="claims-form-group">
          <label className="claims-form-label" htmlFor="lsDod">
            Date of death
          </label>
          <div className="claims-form-input-with-icon">
            <input
              id="lsDod"
              type="date"
              className="claims-form-input"
              value={form.dateOfDeath}
              max={today}
              onChange={(e) => set('dateOfDeath', e.target.value)}
            />
            <Calendar className="claims-form-input-icon" />
          </div>
          {deathDateError && (
            <span className="claims-form-error">{deathDateError}</span>
          )}
        </div>
        <div className="claims-form-group">
          <label className="claims-form-label" htmlFor="lsCause">
            Cause of death
          </label>
          <input
            id="lsCause"
            className="claims-form-input"
            value={form.causeUnknown ? '' : form.causeOfDeath}
            maxLength={500}
            disabled={form.causeUnknown}
            onChange={(e) => set('causeOfDeath', e.target.value)}
          />
          <label className="claims-checkbox-label">
            <input
              type="checkbox"
              checked={form.causeUnknown}
              onChange={(e) => set('causeUnknown', e.target.checked)}
              className="claims-checkbox"
            />
            <div className="claims-checkbox-custom">
              {form.causeUnknown && (
                <svg className="claims-checkbox-check" viewBox="0 0 12 12">
                  <path
                    d="M10 3L4.5 8.5L2 6"
                    stroke="currentColor"
                    strokeWidth="2"
                    fill="none"
                  />
                </svg>
              )}
            </div>
            <span className="claims-checkbox-text">I don’t know the cause</span>
          </label>
        </div>
        <div
          className="claims-form-group"
          role="radiogroup"
          aria-labelledby="lsAccident"
        >
          <span className="claims-form-label" id="lsAccident">
            Did your late spouse die as a result of an accident at work, an
            occupational disease or a military or civilian service injury?
          </span>
          <div className="claims-radio-group">
            {[
              { value: true, label: 'Yes' },
              { value: false, label: 'No' },
            ].map((o) => (
              <div
                key={o.label}
                role="radio"
                tabIndex={0}
                aria-checked={form.deathFromAccident === o.value}
                className={`claims-radio-option ${form.deathFromAccident === o.value ? 'selected' : ''}`}
                onClick={() => set('deathFromAccident', o.value)}
                onKeyDown={(e) => {
                  if (e.key === ' ' || e.key === 'Enter') {
                    e.preventDefault();
                    set('deathFromAccident', o.value);
                  }
                }}
              >
                <div className="claims-radio-circle">
                  <div className="claims-radio-circle-inner" />
                </div>
                <div className="claims-radio-content">
                  <div className="claims-radio-title">{o.label}</div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <h3 className="claims-section-title">
          German pension insurance number (optional)
        </h3>
        <div className="claims-form-group">
          <label className="claims-form-label" htmlFor="lsSv">
            Your late spouse’s insurance number
          </label>
          <input
            id="lsSv"
            className="claims-form-input"
            placeholder="e.g. 12 345678 A 012"
            value={form.svNummer}
            maxLength={50}
            onChange={(e) => set('svNummer', e.target.value)}
          />
          <button
            type="button"
            className="claims-link"
            onClick={() => setShowNumberGuide((v) => !v)}
            aria-expanded={showNumberGuide}
          >
            Where can I find this number?
          </button>
          {showNumberGuide && (
            <span className="claims-help-text">
              It is printed on German payslips, on the social insurance card and
              on letters from the Deutsche Rentenversicherung. It has 12
              characters, for example 12 345678 A 012. If you can’t find it,
              leave it empty: the pension office finds the record from the other
              details, which can take longer.
            </span>
          )}
        </div>

        <EmployersField
          whose="lateSpouse"
          value={employers ?? ['']}
          onChange={setEmployers}
          disabled={isSubmitting}
        />
      </div>
    </ClaimsStepContainer>
  );
}
