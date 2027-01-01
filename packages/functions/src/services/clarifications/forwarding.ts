/**
 * What of a Kontenklärung can be recorded as forwarded (services/
 * document-dispatches): the approved German reply, the signed A0111 and the
 * evidence staff chose. The client's English words and the files nobody
 * chose are not offered.
 */
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { clarifications } from '../../drizzle/schema/clarifications';
import { clientRequests } from '../../drizzle/schema/client-requests';
import { documents } from '../../drizzle/schema/shared';
import { whenTableExists } from '../../utils/missing-table';
import type { ItemSource } from '../document-dispatches/rules';
import { forwardedOn, partsOf, readyResponse, type Exec } from './store';
import { FORM_LABEL, REPLY_LABEL } from './texts';

interface Candidate {
  source: ItemSource;
  id: string;
  documentId: string | null;
  requestId: string | null;
  requestText: string | null;
  fileName: string | null;
  fileType: string | null;
  answer: string | null;
  label: string;
  receivedOn: string | null;
  sentOn: string[];
}

export async function withClarifications<T extends Candidate>(
  exec: Exec,
  claimId: string,
  candidates: T[],
  /** Days something was recorded as sent, by source and id or document. */
  sentOn: (c: Pick<Candidate, 'source' | 'id' | 'documentId'>) => string[]
): Promise<T[]> {
  const rows = await whenTableExists<{ id: string; requestId: string }[]>(
    () =>
      exec.transaction((sp: Exec) =>
        sp
          .select({
            id: clarifications.id,
            requestId: clarifications.requestId,
          })
          .from(clarifications)
          .innerJoin(
            clientRequests,
            eq(clientRequests.id, clarifications.requestId)
          )
          .where(
            and(
              eq(clarifications.claimId, claimId),
              isNotNull(clarifications.requestId)
            )
          )
          .orderBy(asc(clarifications.createdAt), asc(clarifications.id))
      ),
    []
  );
  let out = candidates;
  for (const { id, requestId } of rows) {
    const p = await partsOf(id, exec);
    const sent = await forwardedOn(
      claimId,
      p.responses.map((r) => r.id),
      exec
    );
    const response = readyResponse(p, sent);
    const chosen = new Set(response?.items.flatMap((i) => i.evidence) ?? []);
    out = out.filter(
      (c) =>
        c.requestId !== requestId ||
        (c.source === 'client_file' && chosen.has(c.documentId ?? ''))
    );
    if (!response) continue;
    const add = (c: Pick<Candidate, 'source' | 'id'> & Partial<Candidate>) => {
      const full = {
        documentId: null,
        requestId,
        requestText: 'Kontenklärung',
        fileName: null,
        fileType: null,
        answer: null,
        label: '',
        receivedOn: null,
        ...c,
      };
      out = [...out, { ...full, sentOn: sentOn(full) } as unknown as T];
    };
    add({
      source: 'clarification',
      id: response.id,
      answer: response.germanText,
      label: REPLY_LABEL,
    });
    const offered = new Set(out.map((c) => c.documentId));
    for (const e of p.evidence)
      if (chosen.has(e.documentId) && !offered.has(e.documentId))
        add({
          source: 'clarification_file',
          id: e.id,
          documentId: e.documentId,
          fileName: e.fileName,
          fileType: e.fileType,
        });
    const form = p.forms.find((f) => f.id === response.formId);
    if (!form?.signedDocumentId) continue;
    const [doc] = await exec
      .select()
      .from(documents)
      .where(eq(documents.id, form.signedDocumentId));
    if (doc)
      add({
        source: 'clarification_form',
        id: form.id,
        documentId: doc.id,
        fileName: doc.fileName,
        fileType: doc.fileType,
        label: FORM_LABEL,
      });
  }
  return out;
}
