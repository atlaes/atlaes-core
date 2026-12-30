/**
 * What "What comes next" says below its list. Tested in
 * packages/functions/src/utils/claim-stage-rules.test.ts.
 */
export type StageNotice = 'loading' | 'error' | 'empty' | null;

/** Only an answer of the server can say that nothing is scheduled. */
export function stageNotice(q: {
  loaded: boolean;
  failed: boolean;
  items: number;
}): StageNotice {
  if (q.loaded) return q.items ? null : 'empty';
  return q.failed ? 'error' : 'loading';
}
