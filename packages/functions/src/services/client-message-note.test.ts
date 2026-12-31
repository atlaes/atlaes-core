import { describe, expect, it } from 'vitest';
import { sentNote } from '../../../../apps/admin/lib/client-message-rules';

describe('what the screen says after sending', () => {
  const to = 'client@example.com';
  const recordedAt = '2026-12-31T13:03:20.000Z';

  it('names the address it was sent to', () => {
    expect(sentNote({ to, recordedAt })).toEqual({
      text: 'E-mail sent to client@example.com. It is in the history.',
      tone: 'success',
    });
  });

  it('a repeat is not called sent, and is no error', () => {
    expect(
      sentNote({ repeated: true, to, recordedAt }, 'Europe/Berlin')
    ).toEqual({
      text: 'Not sent again – the same message went out at 14:03 to client@example.com.',
      tone: 'neutral',
    });
    expect(sentNote({ repeated: true }).text).toContain('Not sent again');
  });
});
