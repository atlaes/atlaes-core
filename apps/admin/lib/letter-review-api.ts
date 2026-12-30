import apiClient from './api';

// Client for reading a DRV letter: text, translation, values to confirm and
// the check of the German original (/api/admin/letters/:id/...).

/** What the queue shows on a letter's card. */
export interface LetterBadge {
  deadline: string | null;
  deadlineConfirmed: boolean;
  /** Null: nothing holds the letter up. */
  original: 'needed' | 'legible_copy' | 'translating' | null;
  /** No text was found on them: to confirm as blank before closing. */
  blankPages: number[];
}

export interface Evidence {
  page: number;
  sentence: string;
}

export interface RequestItem {
  item: string;
  person: string;
  mandatory: boolean;
  needs: string[];
}

export interface LetterReading {
  kind: string;
  kindEvidence: Evidence | null;
  state: string;
  deadline: string | null;
  deadlines: (Evidence & {
    for: 'response' | 'objection';
    date: string | null;
    period: string | null;
  })[];
  office: string | null;
  officeEvidence: Evidence | null;
  receivingOffice: string | null;
  issueDate: string | null;
  forms: { number: string; version: string | null; page: number }[];
  requests: (Evidence & RequestItem)[];
  unreadablePages: number[];
}

export type FactField =
  | 'kind'
  | 'state'
  | 'deadline'
  | 'office'
  | 'requests'
  | 'issue_date'
  | 'reply_date'
  | 'case';

export interface FactView {
  field: FactField;
  suggested: unknown;
  decided: { value: unknown; corrected: boolean } | null;
  history: {
    value: unknown;
    corrected: boolean;
    note: string | null;
    by: string | null;
    at: string;
  }[];
}

export interface ReviewPage {
  /** Null: read before texts were kept page by page. */
  page: number | null;
  original: string;
  readable: boolean;
  /** No text was found on it: blank, or too faint to read. */
  blank: boolean;
  translation: string | null;
  problems: string[];
}

export type TranslationStatus =
  | 'waiting'
  | 'running'
  | 'done'
  | 'incomplete'
  | 'failed'
  | 'off';

export type OriginalOutcome = 'checked' | 'legible_copy';

export interface LetterReview {
  pages: ReviewPage[];
  reading: LetterReading | null;
  facts: FactView[];
  translation: {
    /** Null: a letter from before translations. */
    status: TranslationStatus | null;
    attempts: number;
    error: string | null;
    enabled: boolean;
    /** The check of the original is the rule for this letter. */
    checkRequired: boolean;
    mayRequest: boolean;
  };
  original: {
    outcome: OriginalOutcome;
    note: string | null;
    by: string | null;
    at: string;
  } | null;
  mayCheckOriginal: boolean;
  offices: string[];
  claimOffice: string | null;
}

// Below 'admin-letters': whatever refreshes the queue refreshes this too.
export const reviewKey = (id: string) => ['admin-letters', 'review', id];

export async function getLetterReview(id: string): Promise<LetterReview> {
  const { data } = await apiClient.get(`/admin/letters/${id}/review`);
  return data.review;
}

const post = async (
  id: string,
  path: string,
  body: object
): Promise<LetterReview> => {
  const { data } = await apiClient.post(`/admin/letters/${id}/${path}`, body);
  return data.review;
};

export const decideFact = (
  id: string,
  input: { field: FactField; value: unknown; note?: string | null }
) => post(id, 'facts', input);
export const checkOriginal = (
  id: string,
  input: { outcome: OriginalOutcome; note: string }
) => post(id, 'original-checked', input);
export const askForTranslation = (id: string) => post(id, 'translate', {});
