'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getOriginalsFile, getPaperOriginals } from '@/lib/paper-originals-api';
import { formatLongDate } from './format';
import { Button, Card } from './primitives';

const NAMES = {
  poa: 'Power of attorney',
  payment: 'Payment declaration',
} as const;

const T = {
  title: 'Forms to sign by hand and post',
  both: 'Your pension office needs these two forms on paper. Print them, date and sign both by hand, and post both originals in one envelope to our partner law firm:',
  one: 'Your pension office needs this form on paper. Print it, date and sign it by hand, and post the original to our partner law firm:',
  reference: (r: string) => `Your reference: ${r}`,
  a1002:
    'Your certified form A1002 is separate: upload it in your account and keep the original.',
  forms: 'Download the forms',
  guide: 'Download the guide',
  notReady: 'We are still preparing your forms.',
  received: (day: string) =>
    `Both original forms arrived at our partner law firm on ${day}.`,
  failed: 'The file could not be loaded. Please try again.',
};

/** Renders nothing for a client who has nothing to post. */
export function PaperOriginalsPanel({ claimId }: { claimId: string }) {
  const query = useQuery({
    queryKey: ['account-paper-originals', claimId],
    queryFn: () => getPaperOriginals(claimId),
    enabled: !!claimId,
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const o = query.data;
  if (!o) return null;

  const download = async (kind: 'forms' | 'guide', name: string) => {
    setBusy(true);
    setError(false);
    try {
      const url = URL.createObjectURL(await getOriginalsFile(claimId, kind));
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  if (!o.papers.length)
    return o.receivedOn ? (
      <Card title={T.title}>
        <p>{T.received(formatLongDate(o.receivedOn))}</p>
      </Card>
    ) : null;

  return (
    <Card title={T.title}>
      <p>{o.papers.length > 1 ? T.both : T.one}</p>
      <p>
        {o.address.map((line, i) => (
          <span key={i}>
            {line}
            <br />
          </span>
        ))}
      </p>
      <p>{T.reference(o.reference)}</p>
      <p>{o.papers.map((k) => NAMES[k]).join(' · ')}</p>
      <div className="acc-actions">
        {o.formsReady ? (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void download('forms', 'Forms-to-sign-by-hand.pdf')}
          >
            {T.forms}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => void download('guide', 'Guide.pdf')}
        >
          {T.guide}
        </Button>
      </div>
      {!o.formsReady ? <p className="acc-card-muted">{T.notReady}</p> : null}
      {error ? <p role="alert">{T.failed}</p> : null}
      <p className="acc-card-muted">{T.a1002}</p>
    </Card>
  );
}
