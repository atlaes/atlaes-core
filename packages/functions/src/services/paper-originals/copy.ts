/**
 * E-mails about the two paper originals (GPR). The postal receipt is the
 * handover's text (ch. 04), word for word. The request is ours and still to
 * be confirmed by the client. New wording: new version id.
 */
import type { PaperKey } from '../../utils/paper-originals-rules';
import { greeting, p, type GprMail } from '../client-mails/gpr-mail';

export const PAPER_ORIGINALS_COPY_VERSION = 'paper-originals-2026-12-31';

export const PAPER_NAMES: Record<PaperKey, string> = {
  poa: 'Power of attorney',
  payment: 'Payment declaration',
};

export function receiptMail(firstName: string | null): GprMail {
  return {
    subject: 'We’ve received your original documents',
    preheader: '',
    blocks: [
      greeting(firstName),
      p(
        'We’ve received your original power of attorney and payment declaration by post. We’ll let you know when your claim has been sent to the German pension office.'
      ),
    ],
  };
}

export function requestMail(input: {
  firstName: string | null;
  papers: PaperKey[];
  address: string[];
  reference: string;
  url: string;
}): GprMail {
  const several = input.papers.length > 1;
  return {
    subject: several
      ? 'Two forms to sign by hand and post'
      : 'One form to sign by hand and post',
    preheader: 'Your pension office needs the original on paper.',
    blocks: [
      greeting(input.firstName),
      p(
        several
          ? 'Your pension office needs these two forms on paper, signed by hand:'
          : 'Your pension office needs this form on paper, signed by hand:'
      ),
      { kind: 'bullets', items: input.papers.map((k) => PAPER_NAMES[k]) },
      p(
        several
          ? 'Print the forms from your account, date and sign both by hand, and post both originals in one envelope to our partner law firm:'
          : 'Print the form from your account, date and sign it by hand, and post the original to our partner law firm:'
      ),
      p(input.address.join(', ')),
      p(`Your reference: ${input.reference}`),
      p('The attached guide shows you exactly where to date and sign.'),
      p(
        'Your certified form A1002 is separate: upload it in your account and keep the original.'
      ),
      { kind: 'button', label: 'Open my account', url: input.url },
    ],
  };
}
