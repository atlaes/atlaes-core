/**
 * THE SEAM FOR LANE X9 (paper originals). The papers of the claim that the
 * client signs by hand and posts: neither an online signature nor a scan is
 * asked for. Asked by `papersMissing` (identity-correction-state.ts) and
 * nowhere else.
 *
 * At the merge this file goes and `papersMissing` imports `signedByPost`
 * from paper-originals/state.ts. Until then no paper comes by post here, so
 * a changed document always waits for a new signature.
 */
export const signedByPost = async (
  _claimId: string,
  _exec?: unknown
): Promise<ReadonlySet<string>> => new Set();
