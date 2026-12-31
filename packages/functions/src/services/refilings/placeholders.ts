/** What the text can name, as {{name}}. */
export const LETTER_PLACEHOLDERS = [
  'client',
  'dateOfBirth',
  'insuranceNumber',
  'pensionOffice',
  'reference',
  'firstFiledOn',
  'decisionDate',
  'officeReference',
  'waitingPeriodEnd',
  'attachments',
  'date',
] as const;
export type LetterFacts = Record<
  (typeof LETTER_PLACEHOLDERS)[number],
  string | null
>;

export const PLACEHOLDER = /\{\{\s*([^{}]*?)\s*\}\}/g;

/** Names in the text that nothing fills. */
export const unknownPlaceholders = (text: string): string[] => [
  ...new Set(
    [...text.matchAll(PLACEHOLDER)]
      .map((m) => m[1])
      .filter((n) => !LETTER_PLACEHOLDERS.includes(n as never))
  ),
];
