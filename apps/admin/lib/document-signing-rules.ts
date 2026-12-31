/**
 * What the card "Signed documents" shows and sends, apart from React.
 * Tested in packages/functions/src/utils/document-signing-rules.test.ts
 * (this app has no test runner), so import types only.
 */
import type {
  AskBody,
  SigningDocument,
  SigningState,
  SigningVersion,
} from './document-signing-api';

type FormatDate = (iso: string) => string;

export function documentStatus(
  d: Pick<SigningDocument, 'status' | 'waitingSince'>,
  date: FormatDate
): { tone: 'good' | 'wait' | 'bad'; text: string } {
  if (d.status === 'signed') return { tone: 'good', text: 'Signed' };
  if (d.status === 'waiting')
    return {
      tone: 'wait',
      text: d.waitingSince
        ? `With the client since ${date(d.waitingSince)}`
        : 'With the client',
    };
  return {
    tone: 'bad',
    text:
      d.status === 'needs_original'
        ? 'Changed. This office needs the paper original'
        : 'Changed. Needs a new signature',
  };
}

const HOW: Record<SigningVersion['source'], string> = {
  order: 'signed with the order',
  existing: 'signed before versions were kept',
  online: 'signed in the account',
  paper: 'signed on paper',
};

export function versionLine(v: SigningVersion, date: FormatDate): string {
  const first = `Version ${v.version}`;
  const by = v.requestedBy && (v.requestedBy.name || v.requestedBy.email);
  const signed = v.authorisedAt
    ? `${HOW[v.source]}, ${date(v.authorisedAt)}`
    : `sent to the client, ${date(v.createdAt)}${by ? ` by ${by}` : ''}`;
  const over = v.supersededAt
    ? `replaced ${date(v.supersededAt)}${v.supersededReason ? ` (${v.supersededReason})` : ''}`
    : null;
  return [first, signed, over].filter(Boolean).join(' · ');
}

/** The documents the client will be asked for. */
export const toSign = (state: Pick<SigningState, 'documents'>) =>
  state.documents.filter((d) => d.status === 'needs_signature');

export interface AskForm {
  message: string;
  dueDate: string;
  subject: string;
  body: string;
}

/**
 * On the law firm route the request goes out as the usual correction
 * e-mail. On the direct route staff write the e-mail, or send none.
 * Null: something is missing.
 */
export function askBody(
  form: AskForm,
  route: SigningState['route']
): AskBody | null {
  const message = form.message.trim();
  const subject = form.subject.trim();
  const body = form.body.trim();
  if (!message) return null;
  const direct = route === 'direct';
  if (direct && !!subject !== !!body) return null;
  return {
    message,
    dueDate: form.dueDate || null,
    mail: direct && subject ? { subject, body } : null,
  };
}
