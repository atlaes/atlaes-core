/**
 * What of the questionnaire can be forwarded to the pension office
 * (services/document-dispatches): only after staff accepted it, each file
 * with its own name, and the German answers instead of the client's click.
 */

import { inArray } from 'drizzle-orm';
import {
  childRaisingEvidence,
  childRaisingForms,
} from '../../drizzle/schema/child-raising';
import type { ClientRequestRow } from '../../drizzle/schema/client-requests';
import type { Executor } from '../staff-tasks/store';
import {
  EVIDENCE,
  FORM_LABELS,
  type EvidenceKind,
  type FormKind,
} from './questions';

type Request = Pick<ClientRequestRow, 'id' | 'accepts' | 'state'>;

export const mayForwardFile = (r: Request): boolean =>
  r.accepts !== 'children' || r.state === 'accepted';

/** Of the answers to these requests, oldest first: those to offer. */
export const answersToForward = <
  T extends { requestId: string; byClient: boolean },
>(
  requests: Map<string, Request>,
  answers: T[]
): T[] =>
  answers.filter((a) => {
    const r = requests.get(a.requestId)!;
    if (r.accepts !== 'children') return true;
    // The German text of the last check.
    const last = answers
      .filter((x) => x.requestId === r.id && !x.byClient)
      .at(-1);
    return r.state === 'accepted' && a === last;
  });

export const ANSWERS_LABEL = 'answers about raising your children';

/** By document, as the client reads it: "V0805 form", "birth certificate". */
export async function fileLabels(
  exec: Executor,
  documentIds: string[]
): Promise<Map<string, string>> {
  if (!documentIds.length) return new Map();
  const forms: { id: string | null; kind: FormKind }[] = await exec
    .select({ id: childRaisingForms.documentId, kind: childRaisingForms.kind })
    .from(childRaisingForms)
    .where(inArray(childRaisingForms.documentId, documentIds));
  const evidence: { id: string; kind: EvidenceKind }[] = await exec
    .select({
      id: childRaisingEvidence.documentId,
      kind: childRaisingEvidence.kind,
    })
    .from(childRaisingEvidence)
    .where(inArray(childRaisingEvidence.documentId, documentIds));
  const lower = (s: string) => s[0].toLowerCase() + s.slice(1);
  return new Map([
    ...forms.map((f) => [f.id!, FORM_LABELS[f.kind]] as const),
    ...evidence.map((e) => [e.id, lower(EVIDENCE[e.kind])] as const),
  ]);
}
