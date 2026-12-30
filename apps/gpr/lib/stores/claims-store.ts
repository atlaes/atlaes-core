import { create } from 'zustand';
import { ClaimStepName, ClaimType } from '../claims-api';

// Sidebar section structure matching the design
export interface SidebarSection {
  id: string;
  title: string;
  icon: string;
  steps: {
    name: ClaimStepName;
    label: string;
    optional?: boolean;
  }[];
}

export const SIDEBAR_SECTIONS: SidebarSection[] = [
  {
    id: 'personal_info',
    title: 'Personal Information',
    icon: 'user',
    steps: [
      { name: 'claimType', label: 'Claim Type' },
      { name: 'passportUpload', label: 'Passport Upload' },
      { name: 'currentAddress', label: 'Current Address' },
      { name: 'germanSocialInsurance', label: 'German pension insurance' },
    ],
  },
  {
    id: 'documents',
    title: 'Documents',
    icon: 'file',
    steps: [{ name: 'lastAddressInGermany', label: 'Last address in Germany' }],
  },
  {
    id: 'payment_details',
    title: 'Payment Details',
    icon: 'credit-card',
    steps: [{ name: 'bankDetails', label: 'Bank Details' }],
  },
  {
    id: 'signature',
    title: 'Signature',
    icon: 'pen',
    steps: [{ name: 'signDocuments', label: 'Sign Documents' }],
  },
  {
    id: 'id_verification',
    title: 'ID Verification',
    icon: 'shield',
    steps: [
      { name: 'identityConfirmationForm', label: 'Identity confirmation form' },
    ],
  },
  {
    id: 'review_submit',
    title: 'Review & Submit',
    icon: 'send',
    steps: [
      { name: 'reviewInformation', label: 'Review Information' },
      { name: 'finalConfirmation', label: 'Final Confirmation' },
    ],
  },
];

/**
 * Surviving spouse (Figma F2 S01–S13, Johannes' handover 17 Dec 2026):
 * death certificate → late spouse's passport → their details, then the
 * client's own passport and details, the marriage certificate, address,
 * payout, signature, ID, review. No German pension insurance step (the
 * late spouse's number is asked with their details) and no last address
 * in Germany.
 */
export const SURVIVOR_SIDEBAR_SECTIONS: SidebarSection[] = [
  {
    id: 'personal_info',
    title: 'Personal Information',
    icon: 'user',
    steps: [
      { name: 'claimType', label: 'Claim Type' },
      { name: 'lateSpouse', label: 'Your late spouse' },
      { name: 'passportUpload', label: 'Your passport' },
      { name: 'currentAddress', label: 'Current Address' },
    ],
  },
  {
    id: 'documents',
    title: 'Documents',
    icon: 'file',
    steps: [{ name: 'marriageCertificate', label: 'Marriage certificate' }],
  },
  ...SIDEBAR_SECTIONS.slice(2),
];

/** The order comes first; the identity step follows it on the claim page. */
export const ORDER_FIRST = 'order_first';

/** Review, then "Confirm your order"; the ID section comes after both. */
const orderFirst = (sections: SidebarSection[]): SidebarSection[] =>
  sections
    .filter((s) => s.id !== 'id_verification')
    .map((s) =>
      s.id === 'review_submit'
        ? {
            ...s,
            title: 'Review & order',
            steps: s.steps.map((step) =>
              step.name === 'finalConfirmation'
                ? { ...step, label: 'Confirm your order' }
                : step
            ),
          }
        : s
    );

export function sectionsFor(
  claimType?: ClaimType | null,
  orderFlow?: string | null
): SidebarSection[] {
  const sections =
    claimType === 'surviving_spouse'
      ? SURVIVOR_SIDEBAR_SECTIONS
      : SIDEBAR_SECTIONS;
  return orderFlow === ORDER_FIRST ? orderFirst(sections) : sections;
}

export function stepsFor(
  claimType?: ClaimType | null,
  orderFlow?: string | null
): ClaimStepName[] {
  return sectionsFor(claimType, orderFlow).flatMap((section) =>
    section.steps.map((step) => step.name)
  );
}

// Own refund: all step names in order
export const ALL_STEPS: ClaimStepName[] = stepsFor('own_refund');

interface ClaimsStore {
  // Navigation state
  currentStep: ClaimStepName;
  currentSubStep: number;
  /**
   * Set by Edit on the review page: the next "continue" of the edited
   * step goes back to the review instead of through every later step
   * (tester run 21 Dec 2026, 6.2). Any other navigation clears it.
   */
  returnTo: ClaimStepName | null;
  /** Decides the step list (stepsFor); set from the claim and ClaimType. */
  claimType: ClaimType | null;
  /** The claim's order flow; with claimType it decides the step list. */
  orderFlow: string | null;

  // Navigation actions
  setClaimType: (claimType: ClaimType | null) => void;
  goToStep: (step: ClaimStepName) => void;
  editFromReview: (step: ClaimStepName) => void;
  goToNextStep: () => void;
  goToPreviousStep: () => void;
  setSubStep: (subStep: number) => void;
  reset: () => void;

  // Initialize from first incomplete step
  initializeFromClaim: (
    completedSteps: Record<ClaimStepName, boolean>,
    claimType?: ClaimType | null,
    orderFlow?: string | null
  ) => void;
}

export const useClaimsStore = create<ClaimsStore>((set, get) => ({
  currentStep: 'claimType',
  currentSubStep: 0,
  returnTo: null,
  claimType: null,
  orderFlow: null,

  setClaimType: (claimType) => set({ claimType }),

  goToStep: (step) =>
    set({ currentStep: step, currentSubStep: 0, returnTo: null }),

  editFromReview: (step) =>
    set({
      currentStep: step,
      currentSubStep: 0,
      returnTo: 'reviewInformation',
    }),

  goToNextStep: () => {
    const back = get().returnTo;
    if (back) {
      set({ currentStep: back, currentSubStep: 0, returnTo: null });
      return;
    }
    const steps = stepsFor(get().claimType, get().orderFlow);
    const idx = steps.indexOf(get().currentStep);
    if (idx >= 0 && idx < steps.length - 1) {
      set({ currentStep: steps[idx + 1], currentSubStep: 0 });
    }
  },

  goToPreviousStep: () => {
    const steps = stepsFor(get().claimType, get().orderFlow);
    const idx = steps.indexOf(get().currentStep);
    if (idx > 0) {
      set({ currentStep: steps[idx - 1], currentSubStep: 0, returnTo: null });
    }
  },

  setSubStep: (subStep) => set({ currentSubStep: subStep }),

  reset: () =>
    set({
      currentStep: 'claimType',
      currentSubStep: 0,
      returnTo: null,
      claimType: null,
      orderFlow: null,
    }),

  initializeFromClaim: (completedSteps, claimType = null, orderFlow = null) => {
    const firstIncomplete = stepsFor(claimType, orderFlow).find(
      (step) => !completedSteps[step]
    );
    set({
      claimType,
      orderFlow,
      ...(firstIncomplete
        ? { currentStep: firstIncomplete, currentSubStep: 0, returnTo: null }
        : {}),
    });
  },
}));
