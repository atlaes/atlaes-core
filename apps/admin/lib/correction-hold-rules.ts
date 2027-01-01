import type {
  CorrectionHold,
  CorrectionHoldState,
  FirmAnswer,
} from './correction-holds-api';

/** Texts and forms of the hold on the claim page. Pure, tested. */

/** After a pack the firm has was discarded or one of its files replaced. */
export const HELD_FOR_NEW_PACK =
  'The law firm has downloaded the old pack, so the case is on hold. Ask the firm whether it was posted and record the answer under “Hold for a correction”. Nobody writes to the firm automatically.';

/** A file was changed, but the firm still has the pack as it was. */
export function packKeptText(why: 'posted' | 'ended', gpr: boolean): string {
  if (why === 'ended')
    return 'The law firm’s pack was kept: the case has ended and the firm has the pack. If the case goes on after all, discard the pack so that the firm gets a new one.';
  return `The law firm’s pack was kept: a posting is recorded. ${
    gpr
      ? 'Hold the case for a correction if the firm must not post it.'
      : 'Tell the law firm if it must not post it.'
  }`;
}

/** What the firm sees and what staff do next, under an open hold. */
export function holdStatus(state: CorrectionHoldState): {
  tone: 'warn' | 'bad';
  text: string;
  next: string;
} | null {
  const h = state.open;
  if (!h) return null;
  if (state.posted)
    return {
      tone: 'bad',
      text: 'Held, but already posted',
      next: 'The posted pack and its date stay as they are. A manager decides what goes to the pension office and records the outcome here.',
    };
  if (h.firmAnswer === 'posted')
    return {
      tone: 'bad',
      text: 'The law firm says it posted the old pack',
      next: 'No new pack. The firm records the posting date in its portal; it can do that now.',
    };
  if (h.filingState === 'downloaded' && !(h.firmAnswer && h.copiesSetAside))
    return {
      tone: 'warn',
      text: 'On hold: the law firm has to answer',
      next: `The firm downloaded ${h.downloadedVersion ? `version ${h.downloadedVersion}` : 'a pack'}. Ask it whether that was posted and record the answer. An approval alone does not send the case back. Nobody writes to the firm automatically.`,
    };
  return {
    tone: 'warn',
    text: 'On hold: the law firm cannot download or post',
    next:
      // Never downloaded, but a posting date is on the claim.
      h.filingState === 'released' && state.allowed.answer
        ? `${state.resumeBlock ?? ''} If nothing was posted, record that under “Record the law firm’s answer”.`.trim()
        : (state.resumeBlock ?? 'Everything is ready. Resume the submission.'),
  };
}

/** A stopped case in the portal, on the claim page. */
export const stoppedInPortal = (firmHasPack: boolean): string =>
  firmHasPack
    ? 'yes, marked “Versand gesperrt” (the firm has the pack and may have posted it)'
    : 'yes, marked “Versand gesperrt” (the firm never downloaded a pack, so it has nothing to post)';

const ENDED = {
  resumed: 'Resumed',
  settled: 'Outcome recorded',
  route_changed: 'Ended by the change to direct filing',
};

const by = (p: { name: string | null; email: string } | null) =>
  p ? (p.name ?? p.email) : 'former staff member';

/** Shown before and after "posted" is changed to "not posted". */
export function postedLine(
  h: CorrectionHold,
  date: (iso: string) => string
): string | null {
  const p = h.postedRecorded;
  return p ? `“Posted” was recorded ${date(p.at)} by ${by(p.by)}` : null;
}

/** One line per event of a hold, oldest first. */
export function holdLines(
  h: CorrectionHold,
  date: (iso: string) => string
): string[] {
  const lines = [`Held ${date(h.openedAt)} by ${by(h.openedBy)}`];
  const before = h.firmAnswer === 'not_posted' && postedLine(h, date);
  if (before) lines.push(before);
  if (h.firmAnswer && h.firmAnsweredAt)
    lines.push(
      `Law firm: ${answerText(h)} (${date(h.firmAnsweredAt)}, ${by(h.firmAnsweredBy)}). ${h.firmAnswerNote ?? ''}`.trim()
    );
  if (h.endedAt)
    lines.push(
      `${ENDED[h.endKind ?? 'settled']} ${date(h.endedAt)} by ${by(h.endedBy)}${h.endNote ? `. ${h.endNote}` : ''}`
    );
  return lines;
}

function answerText(h: CorrectionHold): string {
  if (h.firmAnswer === 'posted')
    return `posted${h.postedVersion ? `, version ${h.postedVersion}` : ''}`;
  if (h.filingState === 'released') return 'not posted, it never had a pack';
  return h.copiesSetAside
    ? 'not posted, copies set aside'
    : 'not posted, copies not set aside yet';
}

/** null while something is missing; the server checks again. */
export function answerBody(form: {
  holdId: string;
  answer: FirmAnswer | '';
  copiesSetAside: boolean;
  postedVersion: string;
  note: string;
}): Record<string, unknown> | null {
  const note = form.note.trim();
  if (!note || !form.answer) return null;
  if (form.answer === 'not_posted')
    return {
      holdId: form.holdId,
      answer: form.answer,
      copiesSetAside: form.copiesSetAside,
      note,
    };
  const postedVersion = Number(form.postedVersion);
  return Number.isInteger(postedVersion) && postedVersion > 0
    ? { holdId: form.holdId, answer: form.answer, postedVersion, note }
    : null;
}
