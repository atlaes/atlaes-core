'use client';

import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Edit2,
  FileText,
  CheckCircle,
} from 'lucide-react';
import ClaimsStepContainer from '../ClaimsStepContainer';
import ErrorNotice from '../ErrorNotice';
import {
  abmeldungAnswer,
  employersAnswer,
  isOrderFirst,
  missingBeforeConfirmation,
  reviewAddress,
  reviewDate,
} from '../form-state';
import {
  useClaimQuery,
  useClaimDocumentsQuery,
  useCompleteStepMutation,
} from '@/lib/queries/claims-queries';
import { useClaimsStore } from '@/lib/stores/claims-store';
import { issueDateError } from '@/lib/survivor';
import { ClaimStepName } from '@/lib/claims-api';
import { INTAKE_PROFILES } from '@/components/account/payout/intake-profiles';

interface AccordionSectionProps {
  title: string;
  isExpanded: boolean;
  onToggle: () => void;
  onEdit: () => void;
  isComplete: boolean;
  children: React.ReactNode;
}

function AccordionSection({
  title,
  isExpanded,
  onToggle,
  onEdit,
  isComplete,
  children,
}: AccordionSectionProps) {
  return (
    <div className={`claims-accordion-section ${isExpanded ? 'expanded' : ''}`}>
      <button
        type="button"
        className="claims-accordion-header"
        onClick={onToggle}
      >
        <div className="claims-accordion-header-left">
          {isComplete ? (
            <CheckCircle className="w-5 h-5 text-green-500" />
          ) : (
            <div className="claims-accordion-incomplete" />
          )}
          <span className="claims-accordion-title">{title}</span>
        </div>
        <div className="claims-accordion-header-right">
          <button
            type="button"
            className="claims-accordion-edit"
            onClick={(e) => {
              e.stopPropagation();
              onEdit();
            }}
          >
            <Edit2 className="w-4 h-4" />
            <span>Edit</span>
          </button>
          {isExpanded ? (
            <ChevronUp className="w-5 h-5" />
          ) : (
            <ChevronDown className="w-5 h-5" />
          )}
        </div>
      </button>
      {isExpanded && <div className="claims-accordion-content">{children}</div>}
    </div>
  );
}

interface ReviewInformationProps {
  claimId: string;
}

function formatContributionTime(total: number): string {
  const y = Math.floor(total / 12);
  const m = total % 12;
  const parts = [];
  if (y) parts.push(`${y} year${y === 1 ? '' : 's'}`);
  if (m) parts.push(`${m} month${m === 1 ? '' : 's'}`);
  return parts.join(' ') || '0 months';
}

export default function ReviewInformation({ claimId }: ReviewInformationProps) {
  const { data: claim } = useClaimQuery(claimId);
  const { data: documents } = useClaimDocumentsQuery(claimId);
  const completeMutation = useCompleteStepMutation();
  const { editFromReview, goToNextStep } = useClaimsStore();

  const [expandedSections, setExpandedSections] = useState<Set<string>>(
    new Set(['personal', 'passport', 'address', 'german', 'bank'])
  );

  const toggleSection = (section: string) => {
    setExpandedSections((prev) => {
      const next = new Set(prev);
      if (next.has(section)) {
        next.delete(section);
      } else {
        next.add(section);
      }
      return next;
    });
  };

  const handleEdit = (step: ClaimStepName) => {
    editFromReview(step);
  };

  // Shown once the client tries to continue; shrinks as steps are finished.
  const [showMissing, setShowMissing] = useState(false);
  const missing = claim ? missingBeforeConfirmation(claim, documents) : [];

  const handleContinue = async () => {
    if (missing.length) {
      setShowMissing(true);
      return;
    }
    await completeMutation.mutateAsync({
      claimId,
      stepName: 'reviewInformation',
    });
    goToNextStep();
  };

  const isSubmitting = completeMutation.isPending;

  const formatGermanAddress = (
    address:
      | { streetAddress?: string; city?: string; postalCode?: string }
      | null
      | undefined
  ) => {
    if (!address) return 'Not provided';
    const parts = [
      address.streetAddress,
      address.city,
      address.postalCode,
    ].filter(Boolean);
    return parts.join(', ') || 'Not provided';
  };

  const formatAuthority = (authority: string | null | undefined) => {
    if (!authority) return 'Not selected';
    const labels: Record<string, string> = {
      notary_public: 'Notary Public',
      local_government: 'Local Government Office',
      bank_branch: 'Bank Branch',
      police: 'Police Station',
      embassy: 'German Embassy/Consulate',
      justice_of_peace: 'Justice of the Peace',
    };
    return labels[authority] || authority;
  };

  const getDocument = (role: string) => {
    return documents?.find((doc) => doc.documentRole === role);
  };

  const fileValue = (role: string, missing = 'Not uploaded') => {
    const doc = getDocument(role);
    return doc ? (
      <span className="claims-review-file">
        <FileText className="w-4 h-4" />
        {doc.fileName}
      </span>
    ) : (
      missing
    );
  };

  // Surviving spouse (Figma F2 S09): the late spouse's details and the
  // survivor documents; no last address in Germany, no contribution time.
  const survivor = claim?.claimType === 'surviving_spouse';
  const ls = claim?.lateSpouse ?? null;
  const reviewItem = (label: string, value: React.ReactNode, full = false) => (
    <div className={`claims-review-item${full ? ' full-width' : ''}`}>
      <span className="claims-review-label">{label}</span>
      <span className="claims-review-value">{value}</span>
    </div>
  );

  return (
    <ClaimsStepContainer
      claimId={claimId}
      stepName="reviewInformation"
      title="Review Your Information"
      description="Please review all the information you've provided. Click 'Edit' to make changes to any section."
      canContinue={!isSubmitting}
      onContinue={handleContinue}
      continueText="Continue to Confirmation"
    >
      <div className="claims-review-section">
        {/* Personal Information */}
        <AccordionSection
          title="Personal Information"
          isExpanded={expandedSections.has('personal')}
          onToggle={() => toggleSection('personal')}
          onEdit={() => handleEdit('claimType')}
          isComplete={!!claim?.claimType}
        >
          <div className="claims-review-grid">
            <div className="claims-review-item">
              <span className="claims-review-label">Claim Type</span>
              <span className="claims-review-value">
                {claim?.claimType === 'own_refund'
                  ? 'Own pension refund'
                  : claim?.claimType === 'surviving_spouse'
                    ? 'Surviving spouse claim'
                    : 'Not selected'}
              </span>
            </div>
          </div>
        </AccordionSection>

        <AccordionSection
          title={survivor ? 'Your passport' : 'Passport details'}
          isExpanded={expandedSections.has('passport')}
          onToggle={() => toggleSection('passport')}
          onEdit={() => handleEdit('passportUpload')}
          isComplete={
            !!claim?.completedSteps.passportUpload && !!getDocument('passport')
          }
        >
          <div className="claims-review-grid">
            {reviewItem(
              'Name',
              [claim?.firstName, claim?.lastName].filter(Boolean).join(' ') ||
                'Not provided'
            )}
            {reviewItem('Date of birth', reviewDate(claim?.dateOfBirth))}
            {reviewItem(
              'Passport number',
              claim?.passportNumber || 'Not provided'
            )}
            {reviewItem('Passport', fileValue('passport'))}
            {(claim?.birthName || claim?.formerNames) && (
              <div className="claims-review-item full-width">
                <span className="claims-review-label">Previous surnames</span>
                <span className="claims-review-value">
                  {[
                    claim.birthName && `At birth: ${claim.birthName}`,
                    claim.formerNames && `Other: ${claim.formerNames}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>
            )}
          </div>
        </AccordionSection>

        {survivor && (
          <AccordionSection
            title="Your late spouse"
            isExpanded={!expandedSections.has('late-closed')}
            onToggle={() => toggleSection('late-closed')}
            onEdit={() => handleEdit('lateSpouse')}
            isComplete={
              !!ls?.dateOfDeath &&
              typeof ls.deathFromAccident === 'boolean' &&
              (!!ls.causeOfDeath || !!ls.causeUnknown) &&
              !!getDocument('death_certificate') &&
              !!getDocument('deceased_passport')
            }
          >
            <div className="claims-review-grid">
              {reviewItem(
                'Name',
                [ls?.firstName, ls?.lastName].filter(Boolean).join(' ') ||
                  'Not provided'
              )}
              {reviewItem(
                'Previous surnames',
                [
                  ls?.birthName && `${ls.birthName} (surname at birth)`,
                  ls?.formerNames,
                ]
                  .filter(Boolean)
                  .join(' · ') || 'None'
              )}
              {reviewItem('Date of birth', reviewDate(ls?.dateOfBirth))}
              {reviewItem('Place of birth', ls?.placeOfBirth || 'Not provided')}
              {reviewItem('Nationality', ls?.nationality || 'Not provided')}
              {reviewItem('Date of death', reviewDate(ls?.dateOfDeath))}
              {reviewItem(
                'Cause of death',
                ls?.causeUnknown
                  ? 'Not known'
                  : ls?.causeOfDeath || 'Not provided'
              )}
              {reviewItem(
                'Accident, occupational disease or service injury',
                ls?.deathFromAccident === true
                  ? 'Yes'
                  : ls?.deathFromAccident === false
                    ? 'No'
                    : 'Not answered'
              )}
              {reviewItem(
                'German pension insurance number',
                ls?.svNummer || 'Not provided (optional)'
              )}
              {reviewItem('Death certificate', fileValue('death_certificate'))}
              {reviewItem(
                'Late spouse’s passport',
                fileValue('deceased_passport')
              )}
            </div>
          </AccordionSection>
        )}

        {survivor && (
          <AccordionSection
            title="Marriage certificate"
            isExpanded={!expandedSections.has('marriage-closed')}
            onToggle={() => toggleSection('marriage-closed')}
            onEdit={() => handleEdit('marriageCertificate')}
            isComplete={
              !!claim?.marriageCertificateIssueDate &&
              !!getDocument('marriage_certificate') &&
              !issueDateError(
                claim.marriageCertificateIssueDate,
                ls?.dateOfDeath
              ) &&
              !!ls?.dateOfDeath
            }
          >
            <div className="claims-review-grid">
              {reviewItem(
                'Marriage certificate',
                fileValue('marriage_certificate')
              )}
              {reviewItem(
                'Date of issue',
                reviewDate(claim?.marriageCertificateIssueDate)
              )}
            </div>
          </AccordionSection>
        )}

        {/* Current Address */}
        <AccordionSection
          title="Current Address"
          isExpanded={expandedSections.has('address')}
          onToggle={() => toggleSection('address')}
          onEdit={() => handleEdit('currentAddress')}
          isComplete={!!claim?.currentAddress?.addressLine1}
        >
          <div className="claims-review-grid">
            <div className="claims-review-item full-width">
              <span className="claims-review-label">Address</span>
              <span className="claims-review-value">
                {reviewAddress(claim?.currentAddress)}
              </span>
            </div>
          </div>
        </AccordionSection>

        {/* Last Address in Germany */}
        {!survivor && (
          <AccordionSection
            title="Last Address in Germany"
            isExpanded={expandedSections.has('german')}
            onToggle={() => toggleSection('german')}
            onEdit={() => handleEdit('lastAddressInGermany')}
            isComplete={!!claim?.lastGermanAddress?.streetAddress}
          >
            <div className="claims-review-grid">
              <div className="claims-review-item">
                <span className="claims-review-label">German Address</span>
                <span className="claims-review-value">
                  {formatGermanAddress(claim?.lastGermanAddress)}
                </span>
              </div>
              <div className="claims-review-item">
                <span className="claims-review-label">Move-out Date</span>
                <span className="claims-review-value">
                  {reviewDate(claim?.moveOutDate)}
                </span>
              </div>
              <div className="claims-review-item">
                <span className="claims-review-label">Abmeldung</span>
                <span className="claims-review-value">
                  {abmeldungAnswer(claim?.abmeldungMethod)}
                </span>
              </div>
              {employersAnswer(claim) !== null && (
                <div className="claims-review-item">
                  <span className="claims-review-label">
                    Employers in Germany
                  </span>
                  <span className="claims-review-value">
                    {employersAnswer(claim)}
                  </span>
                </div>
              )}
            </div>
          </AccordionSection>
        )}

        {/* Social Insurance */}
        {!survivor && (
          <AccordionSection
            title="Social Insurance Information"
            isExpanded={expandedSections.has('insurance')}
            onToggle={() => toggleSection('insurance')}
            onEdit={() => handleEdit('germanSocialInsurance')}
            isComplete={!!claim?.germanContributionMonths}
          >
            <div className="claims-review-grid">
              <div className="claims-review-item">
                <span className="claims-review-label">
                  German contribution time
                </span>
                <span className="claims-review-value">
                  {claim?.germanContributionMonths
                    ? formatContributionTime(claim.germanContributionMonths)
                    : 'Missing'}
                </span>
              </div>
              <div className="claims-review-item">
                <span className="claims-review-label">SV-Nummer</span>
                <span className="claims-review-value">
                  {claim?.germanSocialInsuranceNumber ||
                    'Not provided (optional)'}
                </span>
              </div>
              <div className="claims-review-item">
                <span className="claims-review-label">
                  Last employer in Germany
                </span>
                <span className="claims-review-value">
                  {claim?.employerName || 'Not provided (optional)'}
                </span>
              </div>
              <div className="claims-review-item">
                <span className="claims-review-label">Payslip</span>
                <span className="claims-review-value">
                  {getDocument('payslip') ? (
                    <span className="claims-review-file">
                      <FileText className="w-4 h-4" />
                      {getDocument('payslip')?.fileName}
                    </span>
                  ) : (
                    'Not uploaded (optional)'
                  )}
                </span>
              </div>
            </div>
          </AccordionSection>
        )}

        {/* Bank Details */}
        <AccordionSection
          title="Bank Details"
          isExpanded={expandedSections.has('bank')}
          onToggle={() => toggleSection('bank')}
          onEdit={() => handleEdit('bankDetails')}
          isComplete={
            !!claim?.bankDetails?.accountHolderName ||
            !!claim?.bankDetailsDeferredAt
          }
        >
          {claim?.bankDetailsDeferredAt ? (
            <p className="claims-review-value">
              You chose to add your bank details later. We&apos;ll ask for them
              before your refund is paid out.
            </p>
          ) : (
            <div className="claims-review-grid">
              <div className="claims-review-item">
                <span className="claims-review-label">Currency</span>
                <span className="claims-review-value">
                  {claim?.requestedCurrency &&
                  claim.preferredCurrency &&
                  claim.requestedCurrency !== claim.preferredCurrency
                    ? `${claim.preferredCurrency} (you asked for ${claim.requestedCurrency})`
                    : claim?.preferredCurrency || 'Not selected'}
                </span>
              </div>
              <div className="claims-review-item">
                <span className="claims-review-label">Account Holder</span>
                <span className="claims-review-value">
                  {claim?.bankDetails?.accountHolderName || 'Not provided'}
                </span>
              </div>
              <div className="claims-review-item">
                <span className="claims-review-label">Bank</span>
                <span className="claims-review-value">
                  {claim?.bankDetails?.bankName || 'Not provided'}
                </span>
              </div>
              {claim?.bankDetails?.iban && (
                <div className="claims-review-item">
                  <span className="claims-review-label">IBAN</span>
                  <span className="claims-review-value">
                    {claim.bankDetails.iban}
                  </span>
                </div>
              )}
              {(claim?.bankRoutingCode || claim?.bankDetails?.bsb) && (
                <div className="claims-review-item">
                  <span className="claims-review-label">
                    {INTAKE_PROFILES[
                      (
                        claim.requestedCurrency ||
                        claim.preferredCurrency ||
                        ''
                      ).toUpperCase()
                    ]?.routing?.label ?? 'BSB'}
                  </span>
                  <span className="claims-review-value">
                    {claim.bankRoutingCode || claim.bankDetails?.bsb}
                  </span>
                </div>
              )}
              {claim?.bankAccountType && (
                <div className="claims-review-item">
                  <span className="claims-review-label">Account type</span>
                  <span className="claims-review-value">
                    {claim.bankAccountType}
                  </span>
                </div>
              )}
              {claim?.bankDetails?.accountNumber && (
                <div className="claims-review-item">
                  <span className="claims-review-label">Account Number</span>
                  <span className="claims-review-value">
                    {claim.bankDetails.accountNumber}
                  </span>
                </div>
              )}
              {claim?.bankDetails?.swiftBic && (
                <div className="claims-review-item">
                  <span className="claims-review-label">SWIFT/BIC</span>
                  <span className="claims-review-value">
                    {claim.bankDetails.swiftBic}
                  </span>
                </div>
              )}
            </div>
          )}
        </AccordionSection>

        {/* Signature */}
        <AccordionSection
          title="Signature"
          isExpanded={expandedSections.has('signature')}
          onToggle={() => toggleSection('signature')}
          onEdit={() => handleEdit('signDocuments')}
          isComplete={
            !!claim?.signatureId &&
            (isOrderFirst(claim) || !!claim?.signatureAuthority)
          }
        >
          <div className="claims-review-grid">
            <div className="claims-review-item">
              <span className="claims-review-label">Signature</span>
              <span className="claims-review-value">
                {claim?.signatureId ? 'Drawn and saved' : 'Not provided'}
              </span>
            </div>
            {!isOrderFirst(claim) && (
              <div className="claims-review-item">
                <span className="claims-review-label">
                  Certifying Authority
                </span>
                <span className="claims-review-value">
                  {formatAuthority(claim?.signatureAuthority)}
                </span>
              </div>
            )}
          </div>
        </AccordionSection>

        {/* Identity Verification: after the order on newer claims */}
        {!isOrderFirst(claim) && (
          <AccordionSection
            title="Identity Confirmation Form"
            isExpanded={expandedSections.has('identity')}
            onToggle={() => toggleSection('identity')}
            onEdit={() => handleEdit('identityConfirmationForm')}
            isComplete={!!getDocument('certified_id_form')}
          >
            <div className="claims-review-grid">
              <div className="claims-review-item">
                <span className="claims-review-label">
                  Certifying Authority
                </span>
                <span className="claims-review-value">
                  {formatAuthority(claim?.idVerificationAuthority)}
                </span>
              </div>
              <div className="claims-review-item">
                <span className="claims-review-label">Certified Form</span>
                <span className="claims-review-value">
                  {getDocument('certified_id_form') ? (
                    <span className="claims-review-file">
                      <FileText className="w-4 h-4" />
                      {getDocument('certified_id_form')?.fileName}
                    </span>
                  ) : (
                    'Not uploaded'
                  )}
                </span>
              </div>
            </div>
          </AccordionSection>
        )}

        {showMissing && missing.length > 0 ? (
          <ErrorNotice message="Before you can continue to the confirmation, please complete:">
            <ul>
              {missing.map((m) => (
                <li key={m.step}>
                  {m.text}{' '}
                  <button
                    type="button"
                    className="claims-link"
                    onClick={() => handleEdit(m.step)}
                  >
                    Go to this step
                  </button>
                </li>
              ))}
            </ul>
          </ErrorNotice>
        ) : null}
      </div>
    </ClaimsStepContainer>
  );
}
