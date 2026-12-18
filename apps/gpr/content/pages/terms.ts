/**
 * /terms — Terms and Conditions, placeholder text (17 Dec 2026).
 *
 * Placeholder until the lawyer's final text arrives. It is written from
 * what the site already promises (pricing, FAQ, withdrawal function,
 * legal notice) so that nothing here contradicts a published page; the
 * withdrawal instructions follow the statutory model (Annex 1 to
 * Art. 246a § 1 (2) EGBGB / Annex I of Directive 2011/83/EU).
 *
 * The page itself does not say it is provisional. Replace the whole file
 * when the final text arrives: keep PATH and the exported names and update
 * TERMS_VERSION_ID and TERMS_VERSION in content/terms-version.ts (each
 * claim stores the version the client agreed to). Open questions for the
 * lawyer are in TERMS_REVIEW below; they are not rendered.
 */
import type { Block } from '@/content/types';

export const PATH = '/terms';

export { TERMS_VERSION, TERMS_VERSION_ID } from '@/content/terms-version';

export const TERMS_META = {
  title: 'Terms and Conditions | Germany Pension Refund',
  description:
    'Terms and conditions of the Germany Pension Refund service by ATLAES GmbH: what the service includes, the success fee, payout, your right of withdrawal and liability.',
};

export const TERMS_TITLE = 'Terms and Conditions';

const EMAIL = 'refund@germanypensionrefund.com';
const WITHDRAW = 'germanypensionrefund.com/withdraw-contract';

export interface TermsSection {
  id: string;
  n: number;
  h2: string;
  blocks: Block[];
}

export const TERMS_SECTIONS: TermsSection[] = [
  {
    id: 'scope',
    n: 1,
    h2: 'Scope and provider',
    blocks: [
      {
        t: 'p',
        x: '1.1 These terms apply to every contract for the Germany Pension Refund service between you and ATLAES GmbH, Kaskelstraße 46, 10317 Berlin, Germany, registered at the Amtsgericht Berlin (Charlottenburg) under HRB 242004 ("we", "us"). Germany Pension Refund is the service brand of ATLAES GmbH. Full company details: Legal Notice.',
        sp: [{ k: 'a', x: 'Legal Notice', href: '/legalnoticedisclaimer' }],
      },
      {
        t: 'p',
        x: '1.2 Our service is offered to consumers. Where you act as a consumer, mandatory consumer protection law always takes precedence over these terms. Other terms do not apply unless we have agreed to them in writing.',
      },
      {
        t: 'p',
        x: '1.3 The contract language is English. The German pension office corresponds in German; we explain its letters to you in plain English.',
      },
      {
        t: 'p',
        x: '1.4 Germany Pension Refund is a private service. We are not part of or affiliated with Deutsche Rentenversicherung or any German authority. You can apply to Deutsche Rentenversicherung directly without our service; the pension office charges no application fee.',
        sp: [
          {
            k: 'b',
            x: 'You can apply to Deutsche Rentenversicherung directly without our service; the pension office charges no application fee.',
          },
        ],
      },
    ],
  },
  {
    id: 'our-services',
    n: 2,
    h2: 'Our services',
    blocks: [
      {
        t: 'p',
        x: '2.1 Free eligibility check. The eligibility check on our website is free and gives a preliminary indication based on your answers. It does not create a contract and is not legal advice.',
        sp: [{ k: 'b', x: 'Free eligibility check.' }],
      },
      {
        t: 'p',
        x: '2.2 Managed refund service. When you sign up for the managed service, we take care of your German pension refund claim. This includes:',
        sp: [{ k: 'b', x: 'Managed refund service.' }],
      },
      {
        t: 'ul',
        items: [
          { x: 'checking your eligibility before a claim is filed;' },
          {
            x: 'preparing the refund application and the documents it needs, such as the power of attorney and the payment declaration;',
          },
          {
            x: 'identifying the responsible pension office and submitting the application to it;',
          },
          {
            x: 'handling ordinary correspondence with the pension office within the agreed scope and monitoring known response and objection deadlines;',
          },
          {
            x: 'explaining the letters and the refund decision to you in plain English (these are explanations, not certified translations);',
          },
          {
            x: 'a status update at least every four weeks while your claim is active, and earlier when something material happens;',
          },
          {
            x: "receiving the refund in our German partner law firm's escrow account and forwarding the balance to the bank account you nominate (section 6).",
          },
        ],
      },
      {
        t: 'p',
        x: '2.3 Legal services. We are not a law firm and do not give legal or tax advice. Where your claim needs legal services, they are provided by our external German partner law firm within the agreed scope, and are covered by the service fee. Representation in an objection, appeal or court proceeding is not included automatically and needs a separate agreement.',
        sp: [{ k: 'b', x: 'Legal services.' }],
      },
      {
        t: 'p',
        x: '2.4 Deregistration add-on. On request, we assist with your German deregistration (Abmeldung) as an optional add-on to a managed claim (section 5.2).',
        sp: [{ k: 'b', x: 'Deregistration add-on.' }],
      },
      {
        t: 'p',
        x: '2.5 No guaranteed result. The pension office alone decides whether you are entitled to a refund, how much it is and when it is paid, and processing times vary. We carry out the services described above with care, but we cannot guarantee a refund, its amount or a processing time.',
        sp: [{ k: 'b', x: 'No guaranteed result.' }],
      },
    ],
  },
  {
    id: 'conclusion-of-contract',
    n: 3,
    h2: 'How the contract is made',
    blocks: [
      {
        t: 'p',
        x: '3.1 The information on our website is not a binding offer. You make an offer to use our managed service when you agree to these terms, complete the claim form and submit it with your signatures. The contract is concluded when we confirm it to you by e-mail.',
      },
      {
        t: 'p',
        x: '3.2 We may decline a claim, for example when our review shows that no refund is possible or when legal restrictions such as international sanctions prevent us from acting. We tell you if we do; no fee is charged.',
      },
      {
        t: 'p',
        x: '3.3 You can see the details of your claim in your account. We keep the contract details and send you the essential information by e-mail.',
      },
    ],
  },
  {
    id: 'your-obligations',
    n: 4,
    h2: 'What we need from you',
    blocks: [
      {
        t: 'ul',
        items: [
          {
            x: 'Give us complete and correct information, and upload the documents we ask for (for example your passport and your deregistration certificate).',
          },
          {
            x: 'Tell us promptly when your details change, such as your address, e-mail address, name or bank details.',
          },
          {
            x: 'Forward to us any letter the pension office sends to you directly, and tell us about any other contact from it.',
          },
          {
            x: 'Do not use another agent or apply separately for the same refund while our contract runs. Only one power of attorney can be in force with the pension office at a time; the power of attorney you sign with us revokes any earlier one.',
          },
          {
            x: 'Have your Certificate of Life and Nationality confirmed by a notary or another accepted authority. The cost of this certification is yours.',
          },
          {
            x: 'Where DRV Oldenburg-Bremen is responsible for your refund, send us the signed originals of the power of attorney and the payment declaration. The cost of sending them is yours unless we expressly agree otherwise.',
          },
        ],
      },
      {
        t: 'p',
        x: 'We are not responsible for delays or a rejection caused by information or documents that are missing, incomplete or incorrect.',
      },
    ],
  },
  {
    id: 'fees',
    n: 5,
    h2: 'Fees',
    blocks: [
      {
        t: 'p',
        x: '5.1 Service fee. Our fee for the managed refund service is 9.75% of the refund paid by the pension office, capped at €2,500. All fees include VAT. There is no minimum fee and nothing to pay upfront. Your fee is the same whichever way you reached us, including through a partner.',
        sp: [{ k: 'b', x: 'Service fee.' }],
      },
      {
        t: 'p',
        x: '5.2 Deregistration add-on. The optional deregistration add-on costs €50 and is paid together with the service fee.',
        sp: [{ k: 'b', x: 'Deregistration add-on.' }],
      },
      {
        t: 'p',
        x: '5.3 When the fee is paid. The fee becomes due when the refund reaches the escrow account. It is deducted there, and you do not make any payment yourself. You receive a statement of the refund, the fee and the amount paid out to you.',
        sp: [{ k: 'b', x: 'When the fee is paid.' }],
      },
      {
        t: 'p',
        x: '5.4 No refund, no fee. If the managed claim produces no refund, no service fee is charged. The only costs you may still have are third-party costs you agreed to separately, such as a local notary, and the costs named in section 4.',
        sp: [{ k: 'b', x: 'No refund, no fee.' }],
      },
      {
        t: 'p',
        x: '5.5 Refund paid to you directly. If the pension office pays the refund to you rather than into the escrow account, the fee is due in the same amount. We send you an invoice, payable within 14 days.',
        sp: [{ k: 'b', x: 'Refund paid to you directly.' }],
      },
    ],
  },
  {
    id: 'payout',
    n: 6,
    h2: 'Payout of your refund',
    blocks: [
      {
        t: 'p',
        x: '6.1 The pension office pays the refund into the escrow account operated by our German partner law firm. After the agreed fee is deducted, the balance is transferred to the bank account you nominate. You do not need a German bank account.',
      },
      {
        t: 'p',
        x: '6.2 Before paying out, we and our partner law firm may check your identity and the account holder, as the law requires. International sanctions and banking restrictions can limit where and in which currency the money can be sent; if they do, we agree another way with you.',
      },
      {
        t: 'p',
        x: '6.3 Transfers outside Germany can carry transfer and currency conversion costs charged by the banks involved, which can reduce the amount you receive.',
      },
      {
        t: 'p',
        x: '6.4 We pay out without undue delay once the refund has arrived and the checks are complete.',
      },
    ],
  },
  {
    id: 'right-of-withdrawal',
    n: 7,
    h2: 'Right of withdrawal',
    blocks: [
      {
        t: 'p',
        x: 'If you are a consumer, you have the following right of withdrawal.',
      },
      { t: 'h3', x: 'Withdrawal instructions' },
      {
        t: 'p',
        x: 'You have the right to withdraw from this contract within 14 days without giving any reason. The withdrawal period will expire after 14 days from the day of the conclusion of the contract.',
      },
      {
        t: 'p',
        x: `To exercise the right of withdrawal, you must inform us (ATLAES GmbH, Kaskelstraße 46, 10317 Berlin, Germany, phone +49 30 49957826, e-mail ${EMAIL}) of your decision to withdraw from this contract by an unequivocal statement (e.g. a letter sent by post or an e-mail). You can also withdraw online with our withdrawal function at ${WITHDRAW}. You may use the model withdrawal form below, but it is not obligatory.`,
        sp: [
          { k: 'a', x: EMAIL, href: 'mailto:' + EMAIL },
          { k: 'a', x: WITHDRAW, href: '/withdraw-contract' },
        ],
      },
      {
        t: 'p',
        x: 'To meet the withdrawal deadline, it is sufficient for you to send your communication concerning your exercise of the right of withdrawal before the withdrawal period has expired.',
      },
      { t: 'h3', x: 'Effects of withdrawal' },
      {
        t: 'p',
        x: 'If you withdraw from this contract, we shall reimburse to you all payments received from you without undue delay and in any event not later than 14 days from the day on which we are informed about your decision to withdraw from this contract. We will carry out such reimbursement using the same means of payment as you used for the initial transaction, unless you have expressly agreed otherwise; in any event, you will not incur any fees as a result of such reimbursement.',
      },
      {
        t: 'p',
        x: 'If you requested to begin the performance of services during the withdrawal period, you shall pay us an amount which is in proportion to what has been provided until you have communicated us your withdrawal from this contract, in comparison with the full coverage of the contract.',
      },
      { t: 'h3', x: 'Applications already submitted' },
      {
        t: 'p',
        x: 'If your refund application has already been submitted to the pension office, withdrawing from our contract does not withdraw the application: under the pension office’s rules, which you confirm before submission, it can no longer be withdrawn, and the pension office may continue to process it. We tell the pension office that our authorisation to receive correspondence has been revoked, so that it writes to you directly in future.',
      },
      { t: 'h3', x: 'Model withdrawal form' },
      {
        t: 'p',
        x: '(If you want to withdraw from the contract, please fill in this form and send it back.)',
      },
      {
        t: 'ul',
        items: [
          {
            x: `To ATLAES GmbH, Kaskelstraße 46, 10317 Berlin, Germany, e-mail ${EMAIL}:`,
          },
          {
            x: 'I/We (*) hereby give notice that I/We (*) withdraw from my/our (*) contract for the provision of the following service (*): Germany Pension Refund managed refund service',
          },
          { x: 'Ordered on (*)/received on (*):' },
          { x: 'Name of consumer(s):' },
          { x: 'Address of consumer(s):' },
          {
            x: 'Signature of consumer(s) (only if this form is notified on paper):',
          },
          { x: 'Date:' },
        ],
      },
      { t: 'p', x: '(*) Delete as appropriate.' },
    ],
  },
  {
    id: 'term-and-termination',
    n: 8,
    h2: 'Term and termination',
    blocks: [
      {
        t: 'p',
        x: '8.1 The contract ends when the refund has been paid out to you, or when the pension office has made its final decision and we have explained it to you.',
      },
      {
        t: 'p',
        x: '8.2 Your statutory rights to terminate the contract are not affected. Either side may terminate the contract for good cause, for example when false information is given. On termination, we confirm to you in writing any fee or other amount that is owed under the law.',
      },
    ],
  },
  {
    id: 'liability',
    n: 9,
    h2: 'Liability',
    blocks: [
      {
        t: 'p',
        x: '9.1 We are liable without limitation for intent and gross negligence, for injury to life, body or health, under the Product Liability Act, and where we have given a guarantee.',
      },
      {
        t: 'p',
        x: '9.2 For slight negligence we are liable only for the breach of an essential contractual obligation, that is an obligation whose fulfilment makes the proper performance of the contract possible in the first place and on which you may regularly rely. In that case our liability is limited to the foreseeable damage typical for this kind of contract.',
      },
      {
        t: 'p',
        x: '9.3 We are not responsible for the decisions, processing times or conduct of the pension office, banks or other third parties outside our control. The calculators and tools on our website give preliminary indications only; your actual eligibility and refund are decided by the pension office on the basis of your official insurance record.',
      },
      {
        t: 'p',
        x: '9.4 These limits also apply to the personal liability of our employees, representatives and agents.',
      },
    ],
  },
  {
    id: 'data-protection',
    n: 10,
    h2: 'Data protection and communication',
    blocks: [
      {
        t: 'p',
        x: '10.1 We process your personal data to perform the contract and share it with our partner law firm and the pension office as far as the claim requires. Details are in our Privacy Policy.',
        sp: [{ k: 'a', x: 'Privacy Policy', href: '/privacy-policy' }],
      },
      {
        t: 'p',
        x: '10.2 We communicate with you mainly by e-mail and through your account. Please keep your e-mail address up to date and check your inbox, including the spam folder, during your claim.',
      },
    ],
  },
  {
    id: 'final-provisions',
    n: 11,
    h2: 'Final provisions',
    blocks: [
      {
        t: 'p',
        x: '11.1 German law applies, excluding the UN Convention on Contracts for the International Sale of Goods. If you are a consumer, this choice of law does not deprive you of the protection of mandatory provisions of the law of the country where you have your habitual residence.',
      },
      {
        t: 'p',
        x: '11.2 If you are a merchant, a legal entity under public law or a special fund under public law, the place of jurisdiction is Berlin.',
      },
      {
        t: 'p',
        x: '11.3 We are neither obliged nor willing to take part in dispute resolution proceedings before a consumer arbitration board.',
      },
      {
        t: 'p',
        x: '11.4 If a provision of these terms is invalid, the rest of the contract remains valid; the statutory provisions apply in place of the invalid provision.',
      },
    ],
  },
];

/**
 * Open questions for the lawyer (not rendered). Each one is a point where
 * the placeholder had to take a position the site does not settle.
 */
export const TERMS_REVIEW: string[] = [
  '3.1 When exactly is the contract concluded: on submitting the claim, on signing, or on our confirmation e-mail? Does that e-mail exist in this form?',
  '7 Do we start work within the 14-day withdrawal period only at the client’s express request? What does the proportional compensation mean under a success fee, and does the right of withdrawal expire early once the service is fully performed?',
  '5.5 Fee when the pension office pays the client directly: invoice and 14-day term are assumptions.',
  '8.2 What is owed when the client terminates after the application was submitted and the refund is paid later?',
  '6 Who bears international transfer and currency conversion costs; may the payout account belong to someone other than the client?',
  '2.3 Should the partner law firm (Vividius) be named, and does the client conclude a separate mandate with it?',
  '11.3 § 36 VSBG statement: same open point as LEGAL REVIEW 2 on the legal notice page.',
  '9 Liability formula: same open point as LEGAL REVIEW 3 on the legal notice page.',
  '11.2 Place of jurisdiction for clients without a general place of jurisdiction in Germany.',
];
