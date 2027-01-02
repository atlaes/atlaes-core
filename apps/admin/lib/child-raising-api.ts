import apiClient from './api';
import type { RequestState } from './client-requests-api';
import type { TaskPerson } from './staff-tasks-api';

/** The V0800/V0805 questionnaire (backend routes/child-raising.ts). */
export type Row = Record<string, string>;
export type Values = Record<string, string | Row[]>;

export interface Question {
  key: string;
  label: string;
  /** On the official form: '6.2.1'. */
  nr?: string;
  hint?: string;
  type: 'text' | 'long' | 'date' | 'country' | 'choice' | 'list';
  options?: { value: string; label: string }[];
  /** Answers that are not offered any more, to show a stored one. */
  was?: { value: string; label: string }[];
  fields?: Question[];
  addLabel?: string;
  when?: { field: string; is: string[] }[];
  optional?: true;
  mayBeUnknown?: true;
}

export interface QuestionnaireSection {
  id: string;
  title: string;
  fields: Question[];
  values: Values;
  problems: { field: string; message: string }[];
}

export interface QuestionnaireEvidence {
  key: string;
  childKey: string;
  kind: string;
  label: string;
  file: { id: string; fileName: string } | null;
  note: string | null;
}

export interface FormEntry {
  key: string;
  /** German title of the part. */
  section: string;
  label: string;
  /** The client's own words as stored. */
  raw: string;
  value: string;
  de: string;
  german: string;
  own: boolean;
  /** No box of the official form fits. */
  noBox: boolean;
}

export interface FormVersion {
  id: string;
  version: number;
  state: 'waiting' | 'authorised' | 'superseded';
  edition: string | null;
  createdAt: string;
  authorisedAt: string | null;
  supersededAt: string | null;
  supersededReason: string | null;
  signed: boolean;
  hasFile: boolean;
  /** Entries the PDF has no place for. */
  notPlaced: string[];
  forwardedOn: string[];
}

export interface QuestionnaireForm {
  key: string;
  title: string;
  reasons: string[];
  status: 'confirmed' | 'waiting' | 'changed';
  entries: FormEntry[];
  text: string;
  parent: 'none' | 'signs' | 'reason';
  parentRequest: { id: string; state: RequestState; answers: string[] } | null;
  versions: FormVersion[];
}

export interface Questionnaire {
  requestId: string;
  state: RequestState;
  dueDate: string | null;
  createdAt: string;
  revision: number;
  done: number;
  total: number;
  complete: boolean;
  children: { key: string; name: string; done: number; total: number }[];
  sections: QuestionnaireSection[];
  evidence: QuestionnaireEvidence[];
  review: string[];
  forms: QuestionnaireForm[];
  earlierForms: { title: string; versions: FormVersion[] }[];
  history: {
    version: number;
    byClient: boolean;
    by: TaskPerson | null;
    channel: string;
    note: string | null;
    /** What a correction changed. */
    changes: {
      section: string;
      label: string;
      from: string | null;
      to: string | null;
    }[];
    at: string;
  }[];
  earlierFiles: {
    id: string;
    label: string;
    fileName: string;
    removedAt: string | null;
    reason: string | null;
  }[];
  canAccept: boolean;
  /** Words of the client nobody gave in German yet. */
  untranslated: { label: string; text: string }[];
  /** Null: not accepted. `current` false: it cannot be forwarded. */
  accepted: { version: number | null; current: boolean } | null;
}

export interface ChildRaisingView {
  questionnaire: Questionnaire | null;
  blocked: string | null;
  files: { documentId: string; fileName: string }[];
  missingPdfs: { form: string; edition: string }[];
}

export type Mail = { subject: string; body: string } | null;
export interface StartBody {
  message: string;
  dueDate: string | null;
  officeDeadline: string | null;
  letterId: string | null;
  mail: Mail;
}
export interface CorrectBody {
  change: { section: string; values: Values };
  revision: number;
  channel: 'phone' | 'email' | 'review';
  note: string;
}
export interface SendBackBody {
  message: string;
  items: { section: string; field: string | null; message: string }[];
  dueDate: string | null;
  mail: Mail;
}

/** Every change answers with the card as it is then. */
export interface Changed {
  view: ChildRaisingView;
  emailed?: boolean;
  emailProblems?: string[];
}

const url = (claimId: string) => `/admin/child-raising/claims/${claimId}`;
const post = async (
  claimId: string,
  path: string,
  body: object
): Promise<Changed> =>
  (await apiClient.post(`${url(claimId)}/${path}`, body)).data;

export async function getChildRaising(
  claimId: string
): Promise<ChildRaisingView> {
  const { data } = await apiClient.get(url(claimId));
  return data.view;
}
export const startQuestionnaire = (id: string, body: StartBody) =>
  post(id, 'start', body);
export const correctAnswers = (id: string, body: CorrectBody) =>
  post(id, 'correct', body);
export const sendBack = (id: string, body: SendBackBody) =>
  post(id, 'send-back', body);
export const linkCertificate = (
  id: string,
  body: { childKey: string; kind: string; documentId: string }
) => post(id, 'link-file', body);
export const saveGerman = (id: string, text: string, german: string) =>
  post(id, 'german', { text, german });
export const acceptAnswers = (id: string, untranslatedOk: boolean) =>
  post(id, 'accept', { untranslatedOk });
export const withdrawAcceptance = (id: string, reason: string) =>
  post(id, 'withdraw-acceptance', { reason });
export async function childRaisingFile(
  claimId: string,
  id: string
): Promise<string> {
  const { data } = await apiClient.get(`${url(claimId)}/files/${id}`);
  return data.url;
}
