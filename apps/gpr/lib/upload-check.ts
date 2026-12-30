/**
 * An upload the automatic check did not recognise (handover v1.2 ch. 04):
 * the client uploads another photo, or keeps this file and our team checks
 * it. A failed transfer is neither: nothing arrived, so it is a retry.
 */
type UploadError = {
  response?: { data?: { code?: unknown; error?: unknown } };
};

export const isNotRecognised = (error: unknown): boolean =>
  (error as UploadError | null)?.response?.data?.code === 'not_recognised';

/** The server's reason instead of axios' text. */
export function uploadErrorMessage(error: unknown): string {
  const response = (error as UploadError | null)?.response;
  const reason = response?.data?.error;
  if (typeof reason === 'string' && reason) return reason;
  return 'The upload did not go through. Please try again.';
}

/** `document` as in "your passport". */
export const manualCheckCopy = (document: string) => ({
  title: `We couldn't verify ${document} automatically`,
  hint: 'Please check that the entire page is visible, the image is clear and there are no reflections.',
  choice:
    "If you've uploaded the correct document, you can continue and our team will check it manually.",
  again: 'Upload another photo',
  proceed: 'Continue with manual verification',
});
