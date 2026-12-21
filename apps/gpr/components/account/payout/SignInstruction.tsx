'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { apiErrorMessage, httpStatus } from '@/lib/account-api';
import payoutApi, {
  type PayoutRelease,
  type PayoutState,
  type ZePreview,
  type ZeSection,
} from '@/lib/payout-api';
import { formatLongDate } from '../format';
import { countryName } from './bank-validation';
import {
  BANK_COPY,
  METHOD_COPY,
  REFUND_COPY,
  SIGN_COPY as T,
  money,
  rateText,
  eur,
  tierText,
} from './copy';
import { Disclosure } from './Disclosure';
import { PayoutFrame, Question, releaseTitle } from './PayoutFrame';
import { ReleaseClosed } from './ReleaseClosed';
import { whenText } from './status';
import { lastFour } from './release-methods';
import { SignaturePad, type SignaturePadHandle } from './SignaturePad';
import { payoutKeys, useInvalidatePayout } from './usePayout';

const BANK = '/account/payout/release/bank';
const TRANSLATION_LABEL =
  'English translation — the German version is authoritative.';

/** Reasons on our side; the client can only wait. */
const BLOCKER_TEXT: Record<string, string> = {
  invoice_missing: 'your invoice is still being issued',
  aktenzeichen_missing: 'the law firm’s file number is not on your case yet',
  atlaes_iban_missing: 'our payment details are being set up',
  funding_account_missing: 'our payment details are being set up',
  figures_check: 'we are checking your refund amounts',
};

/** One language of the payment instruction. */
function DocBlock({ sections, lang }: { sections: ZeSection[]; lang: string }) {
  return (
    <div className="pay-doc-lang" lang={lang}>
      {sections.map((s, i) => (
        <div key={i} className="pay-doc-section">
          {s.heading ? (
            <p className={i === 0 ? 'pay-doc-title' : 'pay-doc-name'}>
              {s.heading}
            </p>
          ) : null}
          {s.lines.map((l) => (
            <p
              key={l}
              className={
                i === 0 || /^\d\. /.test(l) ? 'pay-doc-name' : undefined
              }
            >
              {l}
            </p>
          ))}
        </div>
      ))}
    </div>
  );
}

type Status = 'idle' | 'submitting' | 'checking' | 'notSaved';

/** Screen 4 · Review and sign (spec v1.5; Figma G11, G12). */
export function SignInstruction({ data }: { data: PayoutState }) {
  const router = useRouter();
  const release = data.release;
  const open = release?.status === 'open' ? release : null;
  const preview = useQuery({
    queryKey: payoutKeys.ze(release?.id ?? ''),
    queryFn: () => payoutApi.zePreview(release!.id),
    enabled: !!open,
    // The document stays as it is while the client reads and signs it.
    refetchOnWindowFocus: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  const z = preview.data;
  const blockers = z?.blockers ?? [];
  // The client has something to do in step 3 first.
  const redirect =
    !!open &&
    ['bank_details_missing', 'route_missing', 'details_review'].some(
      (b) => blockers.indexOf(b) >= 0
    );
  useEffect(() => {
    if (redirect) router.replace(BANK);
  }, [redirect, router]);

  if (!open) return <ReleaseClosed data={data} />;
  if (!z || redirect)
    return (
      <PayoutFrame title={releaseTitle(4, data.release?.additional)} step={4}>
        {preview.isError ? (
          <>
            <p className="pay-error" role="alert">
              {apiErrorMessage(
                preview.error,
                'The payment instruction could not be loaded.'
              )}
            </p>
            <button
              type="button"
              className="pay-link"
              onClick={() => void preview.refetch()}
            >
              {T.tryAgain}
            </button>
          </>
        ) : (
          <div className="acc-loading" role="status">
            <Loader2 className="acc-spin" aria-hidden />
            <span>Loading…</span>
          </div>
        )}
      </PayoutFrame>
    );

  const reload = async () => {
    await preview.refetch();
  };
  if (!z.text || !z.version) {
    const estimate = blockers.indexOf('quote_unavailable') >= 0;
    const paused = blockers.indexOf('signing_paused') >= 0;
    const reasons = blockers
      .map((b) => BLOCKER_TEXT[b])
      .filter((r, i, all) => r && all.indexOf(r) === i);
    return (
      <PayoutFrame title={releaseTitle(4, data.release?.additional)} step={4}>
        <Question title={T.title} lead={T.lead} />
        <div className="pay-warn" role="status">
          <div>
            <p className="pay-warn-title">
              {paused
                ? T.pausedTitle
                : estimate
                  ? METHOD_COPY.unavailableTitle
                  : T.notReadyTitle}
            </p>
            <p className="pay-warn-text">
              {paused
                ? T.paused
                : estimate
                  ? METHOD_COPY.unavailable
                  : reasons.length
                    ? T.notReady(reasons.join('; '))
                    : REFUND_COPY.held}
            </p>
            {estimate && !paused ? (
              <button
                type="button"
                className="pay-link"
                onClick={() => void reload()}
              >
                {T.tryAgain}
              </button>
            ) : null}
          </div>
        </div>
        <Link href={BANK} className="pay-link pay-link-center">
          {T.back}
        </Link>
      </PayoutFrame>
    );
  }
  return (
    <Review
      release={open}
      preview={z}
      text={z.text}
      when={whenText(data)}
      reload={reload}
    />
  );
}

const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

function Review({
  release,
  preview: z,
  text,
  when,
  reload,
}: {
  release: PayoutRelease;
  preview: ZePreview;
  text: NonNullable<ZePreview['text']>;
  when: string;
  reload: () => Promise<void>;
}) {
  const router = useRouter();
  const invalidate = useInvalidatePayout();
  const pad = useRef<SignaturePadHandle>(null);
  const [hasInk, setHasInk] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>('idle');
  const [changed, setChanged] = useState<'estimate' | 'other' | null>(
    z.estimateChanged ? 'estimate' : null
  );
  const managed = release.route === 'B';
  const busy = status === 'submitting' || status === 'checking';

  const done = async () => {
    await invalidate();
    router.push('/account/payout/release');
  };

  const submit = async () => {
    setError(null);
    const sig = pad.current?.toDataUrl();
    if (!sig) {
      setError(T.drawFirst);
      return;
    }
    if (!confirmed) {
      setError(T.confirmFirst);
      return;
    }
    setStatus('submitting');
    try {
      await payoutApi.sign(release.id, sig, z.version ?? '');
      await done();
    } catch (e) {
      const code = httpStatus(e);
      if (code === 409) {
        // Something changed since it was shown: review and sign again.
        const estimate = z.quote?.estimate;
        await reload();
        pad.current?.clear();
        setConfirmed(false);
        setChanged(managed && estimate !== undefined ? 'estimate' : 'other');
        setStatus('idle');
        window.scrollTo({ top: 0 });
        return;
      }
      if (code && code < 500) {
        setError(apiErrorMessage(e, 'Your signature could not be submitted.'));
        setStatus('idle');
        return;
      }
      // No answer: look the submission up before anything is repeated.
      setStatus('checking');
      for (const ms of [1500, 3000, 5000]) {
        await wait(ms);
        try {
          const state = await payoutApi.getState();
          if (
            state.release?.id === release.id &&
            state.release.status === 'signed'
          ) {
            await done();
            return;
          }
        } catch {
          // Still offline; look again.
        }
      }
      setStatus('notSaved');
    }
  };

  const openPdf = async (download: boolean) => {
    setError(null);
    try {
      const url = await payoutApi.zeDraftUrl(release.id);
      const a = document.createElement('a');
      a.href = url;
      if (download) a.download = 'Zahlungserklaerung-Entwurf.pdf';
      else a.target = '_blank';
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      setError(apiErrorMessage(e, T.pdfFailed));
    }
  };

  return (
    <PayoutFrame title={releaseTitle(4, release.additional)} step={4}>
      <Question title={T.title} lead={T.lead} />
      {changed ? (
        <div className="pay-warn" role="alert">
          <div>
            <p className="pay-warn-title">
              {changed === 'estimate'
                ? METHOD_COPY.changedTitle
                : T.changedTitle}
            </p>
            <p className="pay-warn-text">
              {changed === 'estimate' ? METHOD_COPY.changed : T.changed}
            </p>
          </div>
        </div>
      ) : null}

      <Summary release={release} preview={z} />

      <div className="pay-callout" role="note">
        <div>
          <p className="pay-warn-title">{REFUND_COPY.whenTitle}</p>
          <p className="pay-warn-text">{when}</p>
        </div>
      </div>

      <section className="pay-stack-16" aria-labelledby="pay-doc-title">
        <div>
          <h2 id="pay-doc-title" className="pay-h2-lg">
            {T.docTitle}
          </h2>
          <p className="pay-doc-note">{T.docNote}</p>
        </div>
        <div
          className="pay-doc pay-doc-scroll"
          role="region"
          aria-label={T.docTitle}
          tabIndex={0}
        >
          <DocBlock sections={text.german} lang="de" />
          <div className="pay-doc-rule" />
          <p className="pay-doc-label">{TRANSLATION_LABEL}</p>
          <DocBlock sections={text.english} lang="en" />
        </div>
        <div className="pay-doc-links">
          <button
            type="button"
            className="pay-link"
            onClick={() => void openPdf(false)}
          >
            {T.open}
          </button>
          <button
            type="button"
            className="pay-link"
            onClick={() => void openPdf(true)}
          >
            {T.download}
          </button>
        </div>
      </section>

      <div className="pay-stack-10">
        <div className="pay-sig-head">
          <span>{T.draw}</span>
          <button
            type="button"
            className="pay-sig-clear"
            onClick={() => pad.current?.clear()}
            disabled={!hasInk || busy}
          >
            {T.clear}
          </button>
        </div>
        <SignaturePad
          ref={pad}
          hint={T.padHint}
          label={T.draw}
          onChange={setHasInk}
        />
      </div>

      <label className="pay-confirm">
        <input
          type="checkbox"
          checked={confirmed}
          disabled={busy}
          onChange={(e) => setConfirmed(e.target.checked)}
        />
        <span>
          {T.confirm}
          {managed ? T.confirmManaged : ''}
        </span>
      </label>
      <p className="pay-muted">{T.later}</p>

      {status === 'checking' ? (
        <div className="pay-callout" role="status">
          <p className="pay-callout-line">{T.checking}</p>
        </div>
      ) : null}
      {status === 'notSaved' ? (
        <p className="pay-error" role="alert">
          {T.notSaved}
        </p>
      ) : null}
      {error ? (
        <p className="pay-error" role="alert">
          {error}
        </p>
      ) : null}

      <button
        type="button"
        className="pay-cta pay-cta-wide"
        onClick={() => void submit()}
        disabled={busy}
      >
        {busy ? T.submitting : status === 'notSaved' ? T.tryAgain : T.cta}
      </button>
      <div className="pay-links">
        <Link href="/contact-us" className="pay-link">
          {T.help}
        </Link>
        <Link href={BANK} className="pay-link">
          {T.back}
        </Link>
      </div>
    </PayoutFrame>
  );
}

type Row = { label: string; value: string; kind?: 'strong' | 'estimate' };

/** "Your payout": amounts, method and the masked account. */
function Summary({
  release,
  preview: z,
}: {
  release: PayoutRelease;
  preview: ZePreview;
}) {
  const a = release.account;
  const route = release.route;
  const rows = release.breakdown?.rows ?? [];
  const total = rows.filter((r) => r.kind === 'total')[0];
  const deductions = rows.filter((r) => r.kind !== 'total');
  const allocation = release.breakdown?.allocation;
  const sent = total?.amount ?? eur(0);
  const q = z.quote;
  const conversion = a?.currency !== 'EUR';

  const method: Row[] = [];
  const notes: string[] = [];
  if (route === 'B' && q) {
    method.push(
      { label: T.method, value: T.managedMethod(q.currency) },
      {
        label: T.costInRate,
        value: `${tierText(q)} (${eur(q.costEur)})`,
      },
      { label: T.rate, value: rateText(q.clientRate, q.currency) },
      {
        label: T.estimate,
        value: money(q.estimate, q.currency),
        kind: 'estimate',
      }
    );
    notes.push(T.managedNote);
  } else if (route === 'C') {
    const b = a?.bankAddress;
    method.push(
      { label: T.method, value: T.swiftMethod },
      { label: T.sent, value: sent, kind: 'strong' },
      { label: T.bank, value: a?.bank ?? '' },
      {
        label: T.bankAddress,
        value: [
          b?.street,
          [b?.postalCode, b?.city].filter(Boolean).join(' '),
          b?.region,
        ]
          .filter(Boolean)
          .join(', '),
      },
      { label: T.bic, value: a?.bic ?? '' }
    );
    notes.push(
      conversion ? `${T.swiftNote} ${T.swiftNoteConversion}` : T.swiftNote
    );
  } else {
    method.push(
      { label: T.method, value: T.sepaMethod },
      { label: T.sent, value: sent, kind: 'strong' },
      { label: T.iban, value: `•••• ${lastFour(a) ?? ''}` }
    );
    notes.push(T.sepaNote);
  }
  if (z.twoTransfers) notes.push(T.twoTransfers(sent));

  const line = (r: Row) => (
    <div key={r.label} data-kind={r.kind}>
      <dt>{r.label}</dt>
      <dd>{r.value}</dd>
    </div>
  );

  return (
    <>
      <section
        className="pay-card pay-details pay-summary"
        aria-labelledby="pay-summary-title"
      >
        <div className="pay-card-head">
          <h2 id="pay-summary-title" className="pay-card-title">
            {T.card}
          </h2>
          <Link href={BANK} className="pay-link">
            {T.edit}
          </Link>
        </div>
        <p className="pay-approved">
          {a
            ? [
                a.accountHolder,
                `${a.bank} •••• ${lastFour(a) ?? ''}`,
                countryName(a.country),
              ].join(' · ')
            : BANK_COPY.reviewTitle}
        </p>
        <dl>
          {deductions.map((r) => line({ label: r.label, value: r.amount }))}
        </dl>
        {allocation ? (
          <Disclosure id="pay-split" title={T.splitTitle}>
            <p>{REFUND_COPY.allocation(allocation)}</p>
          </Disclosure>
        ) : null}
        <dl>
          {total
            ? line({
                label: route === 'B' ? T.forConversion : total.label,
                value: total.amount,
                kind: 'strong',
              })
            : null}
          {method.map(line)}
        </dl>
        {route === 'B' && q ? (
          <p className="pay-muted">{T.source(formatLongDate(q.rateDate))}</p>
        ) : null}
      </section>
      <div className="pay-stack-10">
        {notes.map((n) => (
          <p key={n} className="pay-body-text">
            {n}
          </p>
        ))}
        {route === 'B' ? (
          <p className="pay-founders">{METHOD_COPY.managed.founders}</p>
        ) : null}
      </div>
    </>
  );
}
