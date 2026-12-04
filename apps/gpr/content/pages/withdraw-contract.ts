/**
 * /withdraw-contract copy: the online withdrawal function for the Germany
 * Pension Refund contract. The declaration itself is not here: the screen
 * shows the text the backend builds and stores with the withdrawal
 * (services/contract-withdrawal.ts), so screen and record cannot differ.
 */
export const PATH = '/withdraw-contract';

export const REFUND_EMAIL = 'refund@germanypensionrefund.com';

export const WITHDRAW_META = {
  title: 'Withdraw from your contract | Germany Pension Refund',
  description:
    'Withdraw from your Germany Pension Refund contract online. Sign in, check your details and confirm; you get a confirmation by e-mail straight away.',
};

export const WITHDRAW_HERO = {
  crumbs: [
    { label: 'Home', href: '/' },
    { label: 'Withdraw from contract', href: PATH },
  ],
  eyebrow: 'Your contract',
  h1: 'Withdraw from your contract',
  lead: 'You can withdraw from your Germany Pension Refund contract here. Sign in, check your details and confirm the withdrawal. We send you a confirmation by e-mail straight away.',
};

export const WITHDRAW_COPY = {
  signInTitle: 'Sign in to withdraw',
  signInText:
    'We send a sign-in link to the e-mail address you registered with. After signing in you come back to this page, see your contract details and confirm the withdrawal.',
  signInCta: 'Sign in to withdraw',
  noSignInTitle: 'Can’t sign in?',
  noSignInText:
    'You can also withdraw by e-mail. Write to us from the address you registered with, give your full name and say that you withdraw from your contract:',

  loading: 'Loading your contract…',
  noClaimTitle: 'No contract found',
  noClaimText:
    'We could not find a Germany Pension Refund contract on this account. If you registered with a different e-mail address, sign in with that one. Otherwise, write to us:',
  loadErrorTitle: 'Your contract could not be loaded',
  loadErrorText: 'Please try again in a moment, or write to us:',
  retry: 'Try again',

  confirmTitle: 'Confirm your withdrawal',
  confirmSub:
    'Check the details below. The withdrawal is only made when you press “Confirm withdrawal”.',
  details: {
    fullName: 'Full name',
    email: 'E-mail',
    claimId: 'Claim ID',
    institution: 'Pension institution',
    contractDate: 'Contract date',
  },
  declarationLabel: 'Your withdrawal declaration',
  alreadyWithdrawn: 'This contract has already been withdrawn.',
  confirm: 'Confirm withdrawal',
  confirming: 'Submitting…',
  keep: 'Keep my contract',
  confirmError: 'Something went wrong. Please try again.',

  successTitle: 'Withdrawal received',
  successText: 'We have received your contract withdrawal.',
  successEmail: 'A confirmation has been sent to',
  successSubmitted:
    'Your refund application had already been submitted. We will tell the pension institution that our authorization to receive correspondence has been revoked; future correspondence should then be sent directly to you. The institution may need some time to update its records.',
  backToAccount: 'Back to my account',
};

/** Pension institution of a DRV refund case. */
export const DRV_INSTITUTION = 'Deutsche Rentenversicherung';
