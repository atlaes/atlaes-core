'use client';

import React, { useEffect } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import { useClaimQuery } from '@/lib/queries/claims-queries';
import { useClaimsStore } from '@/lib/stores/claims-store';
import { ClaimsFrame, claimStepTitle } from '@/components/claims/ClaimsFrame';
import { claimNumber } from '@/lib/claims-api';
import { claimNotice } from '@/lib/claim-status';
import { identityStepOpen } from '@/components/claims/form-state';

// Step components
import ClaimType from '@/components/claims/steps/ClaimType';
import PassportUpload from '@/components/claims/steps/PassportUpload';
import CurrentAddress from '@/components/claims/steps/CurrentAddress';
import GermanSocialInsurance from '@/components/claims/steps/GermanSocialInsurance';
import LastAddressInGermany from '@/components/claims/steps/LastAddressInGermany';
import BankDetails from '@/components/claims/steps/BankDetails';
import SignDocuments from '@/components/claims/steps/SignDocuments';
import IdentityWindow from '@/components/claims/steps/IdentityWindow';
import IdentityVerification from '@/components/claims/steps/IdentityVerification';
import ReviewInformation from '@/components/claims/steps/ReviewInformation';
import FinalConfirmation from '@/components/claims/steps/FinalConfirmation';
import LateSpouse from '@/components/claims/steps/LateSpouse';
import MarriageCertificate from '@/components/claims/steps/MarriageCertificate';

// Step components now receive claimId as a prop
interface StepComponentProps {
  claimId: string;
}

const STEP_COMPONENTS: Record<
  string,
  React.ComponentType<StepComponentProps>
> = {
  claimType: ClaimType,
  passportUpload: PassportUpload,
  lateSpouse: LateSpouse,
  marriageCertificate: MarriageCertificate,
  currentAddress: CurrentAddress,
  germanSocialInsurance: GermanSocialInsurance,
  lastAddressInGermany: LastAddressInGermany,
  bankDetails: BankDetails,
  signDocuments: SignDocuments,
  identityConfirmationForm: IdentityVerification,
  reviewInformation: ReviewInformation,
  finalConfirmation: FinalConfirmation,
};

export default function ClaimWizardPage() {
  const params = useParams();
  const router = useRouter();
  const { user, isLoading: authLoading } = useAuth();
  const claimId = params.id as string;
  const authed = !authLoading && !!user;

  // React Query for claim data — only once the session is known, so an
  // anonymous visitor is sent to sign in instead of seeing a 401 flash.
  const { data: claim, isLoading, error } = useClaimQuery(claimId, authed);

  // Zustand for navigation
  const { currentStep, claimType, orderFlow, initializeFromClaim } =
    useClaimsStore();

  // Redirect if not authenticated
  useEffect(() => {
    if (!authLoading && !user) {
      router.push('/auth?redirect=' + encodeURIComponent(`/claims/${claimId}`));
    }
  }, [user, authLoading, claimId, router]);

  // Initialize navigation from claim's completed steps
  useEffect(() => {
    if (claim?.completedSteps) {
      initializeFromClaim(
        claim.completedSteps,
        claim.claimType ?? null,
        claim.orderFlow ?? null
      );
    }
  }, [
    claim?.completedSteps,
    claim?.claimType,
    claim?.orderFlow,
    initializeFromClaim,
  ]);

  if (!authed || isLoading) {
    return (
      <ClaimsFrame title="Your claim">
        <div className="claims-wizard-loading">
          <div className="claims-spinner" />
          <span>Loading claim...</span>
        </div>
      </ClaimsFrame>
    );
  }

  if (error) {
    return (
      <ClaimsFrame title="Your claim">
        <div className="claims-wizard-error">
          <h2>Error Loading Claim</h2>
          <p>
            {error instanceof Error ? error.message : 'Failed to load claim'}
          </p>
          <button
            onClick={() => router.push('/claims')}
            className="claims-btn claims-btn-primary"
          >
            Back to Claims
          </button>
        </div>
      </ClaimsFrame>
    );
  }

  if (!claim) {
    return (
      <ClaimsFrame title="Your claim">
        <div className="claims-wizard-error">
          <h2>Claim Not Found</h2>
          <p>
            The claim you're looking for doesn't exist or you don't have access
            to it.
          </p>
          <button
            onClick={() => router.push('/claims')}
            className="claims-btn claims-btn-primary"
          >
            Back to Claims
          </button>
        </div>
      </ClaimsFrame>
    );
  }

  // Ordered, and the certificate has to wait: for the filing date, for the
  // client's answers, or for our check of what changed.
  if (
    claim.identityPhase === 'waiting' ||
    claim.identityPhase === 'questions' ||
    claim.identityPhase === 'review'
  ) {
    return (
      <ClaimsFrame title="Your claim · Identity">
        <main className="claims-wizard-main">
          <IdentityWindow claim={claim} />
        </main>
      </ClaimsFrame>
    );
  }

  // Ordered, and the certified form is still to come: the one open step.
  if (identityStepOpen(claim)) {
    return (
      <ClaimsFrame title="Your claim · Identity">
        <main className="claims-wizard-main">
          <IdentityVerification claimId={claimId} afterOrder />
        </main>
      </ClaimsFrame>
    );
  }

  // Only drafts are editable; everything else gets its own notice.
  if (claim.status !== 'draft') {
    const notice = claimNotice(claim);
    return (
      <ClaimsFrame title="Your claim">
        <div className="claims-wizard-submitted">
          <div className="claims-wizard-submitted-content">
            <h2>{notice.title}</h2>
            <p>{notice.body}</p>
            {notice.account ? (
              <p>
                <Link href="/account" className="claims-link">
                  Go to your account
                </Link>
              </p>
            ) : null}
            {notice.contact ? (
              <p>
                <Link href="/contact-us" className="claims-link">
                  Contact us
                </Link>
              </p>
            ) : null}
            <p className="claims-success-number">
              Your claim number: <strong>{claimNumber(claim.id)}</strong>
            </p>
            <button
              onClick={() => router.push('/claims')}
              className="claims-btn claims-btn-primary"
            >
              Back to Claims
            </button>
          </div>
        </div>
      </ClaimsFrame>
    );
  }

  const StepComponent = STEP_COMPONENTS[currentStep];

  if (!StepComponent) {
    return (
      <ClaimsFrame title="Your claim">
        <div className="claims-wizard-error">
          <h2>Invalid Step</h2>
          <p>The current step "{currentStep}" is not recognized.</p>
          <button
            onClick={() => router.push('/claims')}
            className="claims-btn claims-btn-primary"
          >
            Back to Claims
          </button>
        </div>
      </ClaimsFrame>
    );
  }

  return (
    <ClaimsFrame
      title={claimStepTitle(currentStep, claimType, orderFlow)}
      progress
    >
      <main className="claims-wizard-main">
        <StepComponent claimId={claimId} />
      </main>
    </ClaimsFrame>
  );
}
