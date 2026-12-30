/**
 * Decisions of the claim form's last steps (signature, identity form,
 * review), kept out of the components so they can be tested.
 */
import type {
  AbmeldungMethod,
  CertifyingAuthority,
  Claim,
  ClaimDocument,
  ClaimStepName,
  UpdateClaimRequest,
} from '@/lib/claims-api';
import { ORDER_FIRST, sectionsFor, stepsFor } from '@/lib/stores/claims-store';
import { countryName } from '@/components/account/payout/bank-validation';

// ------------------------------------------------- certifying authority

type Authorities = Pick<
  Claim,
  'signatureAuthority' | 'idVerificationAuthority'
>;

/** Identity step: its own answer, else the one given with the signature. */
export function identityAuthority(
  claim: Authorities | undefined
): CertifyingAuthority | null {
  return claim?.idVerificationAuthority ?? claim?.signatureAuthority ?? null;
}

/**
 * Signature step: the choice counts for the identity form too, unless the
 * client has picked a different authority there or uploaded the certified
 * form: then the answer there says who certified that file. `documents`
 * undefined: not known whether it is uploaded, so the answer stays as well.
 */
export function signatureAuthorityUpdate(
  claim: Authorities | undefined,
  chosen: CertifyingAuthority,
  documents: Pick<ClaimDocument, 'documentRole'>[] | undefined
): Pick<UpdateClaimRequest, 'signatureAuthority' | 'idVerificationAuthority'> {
  const own = claim?.idVerificationAuthority;
  const formOpen =
    !!documents &&
    !documents.some((d) => d.documentRole === 'certified_id_form');
  return formOpen && (!own || own === claim?.signatureAuthority)
    ? { signatureAuthority: chosen, idVerificationAuthority: chosen }
    : { signatureAuthority: chosen };
}

// ------------------------------------------------- identity form (A1002)

export const CERTIFIED_FORM_MISSING =
  'Please upload your certified form before you continue. We need it to submit your claim.';

export type IdentitySubStep =
  | 'download'
  | 'instructions'
  | 'authority'
  | 'upload';

export const IDENTITY_SUB_STEPS: { id: IdentitySubStep; title: string }[] = [
  { id: 'download', title: 'Download Form' },
  { id: 'instructions', title: 'Instructions' },
  { id: 'authority', title: 'Select Authority' },
  { id: 'upload', title: 'Upload Document' },
];

/** The green tick: passed, and for the form also really downloaded. */
export function identitySubStepDone(
  step: IdentitySubStep,
  current: IdentitySubStep,
  downloaded: boolean
): boolean {
  if (step === 'download') return downloaded;
  const at = (id: IdentitySubStep) =>
    IDENTITY_SUB_STEPS.findIndex((s) => s.id === id);
  return at(step) < at(current);
}

/** Order first: the certified form is asked for after the order. */
export const isOrderFirst = (
  claim: Pick<Claim, 'orderFlow'> | undefined
): boolean => claim?.orderFlow === ORDER_FIRST;

/** Handover v1.2 ch. 04, "Active identity step". */
export const IDENTITY_AFTER_ORDER = {
  title: 'Your online application is complete',
  lead: 'Before your claim can be filed, your identity must be confirmed.',
  download: 'Download my certificate',
  upload: 'Upload my completed certificate',
};

/**
 * The claim page shows the identity step: ordered, and the certified form
 * has not arrived. The server marks the step with the upload.
 */
export function identityStepOpen(
  claim: Pick<Claim, 'orderFlow' | 'status'> &
    Partial<Pick<Claim, 'completedSteps'>>
): boolean {
  return (
    isOrderFirst(claim) &&
    (claim.status === 'submitted' || claim.status === 'processing') &&
    !claim.completedSteps?.identityConfirmationForm
  );
}

// ------------------------------------------------- review

export interface MissingStep {
  step: ClaimStepName;
  text: string;
}

/**
 * What stands between the review and the confirmation, in form order. The
 * form reopens the first unfinished step, so leaving the review with one
 * would send the client back there without a word.
 */
export function missingBeforeConfirmation(
  claim: Pick<Claim, 'claimType' | 'completedSteps' | 'orderFlow'>,
  documents: Pick<ClaimDocument, 'documentRole'>[] | undefined
): MissingStep[] {
  const labels = sectionsFor(claim.claimType, claim.orderFlow).flatMap(
    (s) => s.steps
  );
  const steps = stepsFor(claim.claimType, claim.orderFlow);
  const noForm =
    !!documents &&
    !documents.some((d) => d.documentRole === 'certified_id_form');
  return steps
    .slice(0, steps.indexOf('reviewInformation'))
    .filter(
      (step) =>
        !claim.completedSteps[step] ||
        (step === 'identityConfirmationForm' && noForm)
    )
    .map((step) => {
      const label = labels.find((l) => l.name === step)?.label ?? step;
      return {
        step,
        text:
          step === 'identityConfirmationForm' && noForm
            ? `${label}: your certified form is not uploaded yet`
            : `${label}: this step is not finished yet`,
      };
    });
}

/** The client's answer in "Last address in Germany". */
export function abmeldungAnswer(
  method: AbmeldungMethod | string | null | undefined
): string {
  if (!method) return 'Not provided yet';
  const labels: Record<string, string> = {
    uploaded: 'Certificate uploaded',
    manual: 'Deregistered, but without the certificate',
    service_requested: 'Service requested (+€50)',
  };
  return labels[method] || method;
}

export function reviewAddress(address: Claim['currentAddress']): string {
  return (
    [
      address?.addressLine1,
      address?.city,
      address?.postalCode,
      countryName(address?.country),
    ]
      .filter(Boolean)
      .join(', ') || 'Not provided'
  );
}

/** Calendar dates: read as UTC, or they move a day west of Greenwich. */
export function reviewDate(date: string | null | undefined): string {
  if (!date) return 'Not provided';
  return new Date(date).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}
