/**
 * What of the questionnaire can be forwarded to the pension office
 * (services/document-dispatches): only what staff accepted, and only while
 * it still says the same. Each file has its own name and version, and the
 * German answers take the place of the client's click.
 */

import { inArray } from 'drizzle-orm';
import {
  childRaisingEvidence,
  childRaisingForms,
} from '../../drizzle/schema/child-raising';
import type {
  ClientRequestRow,
  clientRequestEvents,
} from '../../drizzle/schema/client-requests';
import type { Executor } from '../staff-tasks/store';
import {
  EVIDENCE,
  FORM_LABELS,
  type EvidenceKind,
  type FormKind,
} from './questions';
import { allGerman, load, type Loaded } from './store';

type EventRow = typeof clientRequestEvents.$inferSelect;

export const ANSWERS_LABEL = 'answers about raising your children';

/**
 * The German text of the last acceptance, if it still says what the answers
 * say now: with another address on the claim it does not, for example.
 * `answers`: of this request, oldest first.
 */
export function acceptedText<
  T extends Pick<EventRow, 'requestId' | 'byClient' | 'text'>,
>(l: Pick<Loaded, 'request' | 'q' | 'claim'>, answers: T[]): T | null {
  if (l.request.state !== 'accepted') return null;
  const last = answers
    .filter((a) => a.requestId === l.request.id && !a.byClient)
    .at(-1);
  return last && last.text === allGerman(l) ? last : null;
}

/** The version of the answers that was accepted. */
export const versionAccepted = (
  e: Pick<EventRow, 'details'>
): number | null => {
  const v = e.details?.version;
  return typeof v === 'number' ? v : null;
};

export interface ForwardingOffer {
  /** Of the files that came with requests: this one can be offered. */
  mayForwardFile: (r: Pick<ClientRequestRow, 'id' | 'accepts'>) => boolean;
  /** Of the written answers: those to offer, in the same order. */
  answersToForward: (answers: EventRow[]) => EventRow[];
}

/** For the requests of one claim and the answers to them, oldest first. */
export async function offerOf(
  exec: Executor,
  requests: ClientRequestRow[],
  answers: EventRow[]
): Promise<ForwardingOffer> {
  const mine = new Set<string>();
  const texts = new Map<string, EventRow>();
  for (const r of requests.filter((x) => x.accepts === 'children')) {
    mine.add(r.id);
    const l = await load({ requestId: r.id }, exec);
    const text = l && acceptedText(l, answers);
    if (text) texts.set(r.id, text);
  }
  return {
    mayForwardFile: (r) => r.accepts !== 'children' || texts.has(r.id),
    answersToForward: (list) =>
      list.filter(
        (a) => !mine.has(a.requestId) || texts.get(a.requestId)?.id === a.id
      ),
  };
}

export interface FileLabel {
  label: string;
  /** Of a signed form. */
  version: number | null;
}

/** By document, as the client reads it: "V0805 form", "birth certificate". */
export async function fileLabels(
  exec: Executor,
  documentIds: string[]
): Promise<Map<string, FileLabel>> {
  if (!documentIds.length) return new Map();
  const forms: { id: string | null; kind: FormKind; version: number }[] =
    await exec
      .select({
        id: childRaisingForms.documentId,
        kind: childRaisingForms.kind,
        version: childRaisingForms.version,
      })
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
  return new Map<string, FileLabel>([
    ...forms.map(
      (f) =>
        [f.id!, { label: FORM_LABELS[f.kind], version: f.version }] as const
    ),
    ...evidence.map(
      (e) => [e.id, { label: lower(EVIDENCE[e.kind]), version: null }] as const
    ),
  ]);
}
