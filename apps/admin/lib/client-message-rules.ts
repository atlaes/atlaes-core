export interface MessageOutcome {
  /** Nothing new went out: the same message had gone out already. */
  repeated?: true;
  to?: string;
  recordedAt?: string;
}

/** What the screen says after "Send". */
export function sentNote(
  outcome: MessageOutcome,
  /** Default: the time zone of the reader, as in the history. */
  timeZone?: string
): { text: string; tone: 'success' | 'neutral' } {
  const to = outcome.to || 'the client';
  if (!outcome.repeated)
    return {
      text: `E-mail sent to ${to}. It is in the history.`,
      tone: 'success',
    };
  const at = outcome.recordedAt ? new Date(outcome.recordedAt) : null;
  const time =
    at && !isNaN(at.getTime())
      ? at.toLocaleTimeString('de-DE', {
          hour: '2-digit',
          minute: '2-digit',
          timeZone,
        })
      : null;
  return {
    text: `Not sent again – the same message went out${time ? ` at ${time}` : ' a moment ago'} to ${to}.`,
    tone: 'neutral',
  };
}
