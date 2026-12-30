'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { CodeInput } from './CodeInput';
import {
  FootNote,
  PrimaryButton,
  SecondaryButton,
  StepCard,
} from './PortalAuthChrome';
import {
  PortalChallenge,
  PortalSession,
  TwoFactorApiError,
  confirmEnrolment,
  startEnrolment,
} from '@/lib/two-factor-api';
import { copyText } from '@/components/portal/ui';
import { twoFactorError } from '@/lib/portal/errors';

/**
 * First-time set-up of two-factor sign-in. Not drawn in Figma: it reuses
 * the Step 2 card of frame 01 (1030:5154). The QR code is an SVG built by
 * the backend's own encoder (services/totp/qr.ts, no dependency); the key
 * is also shown for manual entry.
 */
export function EnrolmentCard({
  challenge,
  countdown,
  expired,
  expiredMessage,
  onEnrolled,
  onAlreadyEnrolled,
}: {
  challenge: PortalChallenge | null;
  countdown: ReactNode;
  expired: boolean;
  expiredMessage: string | null;
  onEnrolled: (session: PortalSession, recoveryCodes: string[]) => void;
  onAlreadyEnrolled: () => void;
}) {
  const [setup, setSetup] = useState<{
    qrSvg: string;
    manualKey: string;
  } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    startEnrolment(challenge)
      .then((r) => {
        if (!cancelled) setSetup({ qrSvg: r.qrSvg, manualKey: r.manualKey });
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof TwoFactorApiError && err.code === 'already_enrolled') {
          onAlreadyEnrolled();
          return;
        }
        setLoadError(
          twoFactorError(
            err,
            'Die Einrichtung konnte nicht gestartet werden. Bitte laden Sie die Seite neu.'
          )
        );
      });
    return () => {
      cancelled = true;
    };
    // Start once per mount; a new secret replaces the unconfirmed one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = async (value = code) => {
    if (busy || expired) return;
    if (value.length !== 6) {
      setError('Bitte geben Sie den sechsstelligen Code ein.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { recoveryCodes, ...session } = await confirmEnrolment(
        challenge,
        value
      );
      onEnrolled(session, recoveryCodes);
    } catch (err) {
      setError(twoFactorError(err));
      setCode('');
      setBusy(false);
    }
  };

  const shownError = expired ? expiredMessage : error ?? loadError;

  return (
    <StepCard
      step="Schritt 2 von 2"
      title="Authenticator-App einrichten"
      intro="Scannen Sie den QR-Code mit Ihrer Authenticator-App. Geben Sie anschließend den angezeigten Code ein."
      labelledBy="portal-step-2"
    >
      <div className="flex w-full flex-col items-start gap-4 sm:flex-row sm:items-center">
        <div
          className="flex h-[168px] w-[168px] shrink-0 items-center justify-center overflow-hidden rounded-[10px] border border-[#c6c6c6] bg-white"
          aria-label="QR-Code für Ihre Authenticator-App"
        >
          {setup ? (
            // Server-generated SVG from our own encoder (no user content).
            <img
              src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(setup.qrSvg)}`}
              alt="QR-Code für Ihre Authenticator-App"
              width={160}
              height={160}
            />
          ) : (
            <span className="h-6 w-6 animate-spin rounded-full border-2 border-[#002691] border-t-transparent" />
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <p className="text-[13px] font-semibold leading-[1.4] text-[#181818]">
            Scannen nicht möglich? Geben Sie diesen Schlüssel ein
          </p>
          <code className="break-all rounded-[10px] bg-[#f1f1f1] px-3 py-2 font-mono text-[14px] leading-[1.5] tracking-[0.04em] text-[#181818]">
            {setup?.manualKey ?? '…'}
          </code>
          <p className="text-[13px] leading-[1.5] text-[#8c8c8c]">
            Zeitbasiert, 6 Ziffern, 30 Sekunden.
          </p>
        </div>
      </div>
      <form
        className="flex w-full flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <CodeInput
          value={code}
          onChange={(v) => {
            setCode(v);
            if (error) setError(null);
          }}
          onComplete={(v) => submit(v)}
          disabled={!setup || expired || busy}
          invalid={!!shownError}
        />
        <FootNote>{countdown}</FootNote>
        {shownError && (
          <FootNote tone="error" role="alert">
            {shownError}
          </FootNote>
        )}
        <PrimaryButton
          type="submit"
          disabled={!setup || expired || busy}
        >
          {busy ? 'Wird geprüft …' : 'Weiter'}
        </PrimaryButton>
      </form>
      <FootNote>Probleme bei der Anmeldung? Bitte wenden Sie sich an ATLAES.</FootNote>
    </StepCard>
  );
}

/** Recovery codes, shown exactly once after set-up. */
export function RecoveryCodesCard({
  codes,
  onContinue,
}: {
  codes: string[];
  onContinue: () => void;
}) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);
  const text = codes.join('\n');

  const copy = async () => setCopied(await copyText(text));

  const download = () => {
    const blob = new Blob(
      [`Vividius Kanzleiportal – Wiederherstellungscodes\n\n${text}\n`],
      { type: 'text/plain' }
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Kanzleiportal-Wiederherstellungscodes.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <StepCard
      step="Einrichtung abgeschlossen"
      title="Wiederherstellungscodes speichern"
      intro="Falls Sie keinen Zugriff mehr auf Ihre Authenticator-App haben, können Sie sich mit jedem dieser Codes einmal anmelden. Die Codes werden nur jetzt angezeigt."
      labelledBy="portal-recovery"
    >
      <ul className="grid w-full grid-cols-2 gap-2" aria-label="Wiederherstellungscodes">
        {codes.map((c) => (
          <li
            key={c}
            className="rounded-[10px] border border-[#c6c6c6] bg-white px-3 py-2 text-center font-mono text-[14px] tracking-[0.04em] text-[#181818]"
          >
            {c}
          </li>
        ))}
      </ul>
      <div className="flex w-full flex-wrap gap-3">
        <SecondaryButton type="button" onClick={copy}>
          {copied ? 'Kopiert' : 'Codes kopieren'}
        </SecondaryButton>
        <SecondaryButton type="button" onClick={download}>
          Herunterladen
        </SecondaryButton>
      </div>
      {copied === false && (
        <FootNote tone="error" role="alert">
          Kopieren fehlgeschlagen. Bitte kopieren Sie den Wert manuell.
        </FootNote>
      )}
      <label className="flex items-start gap-3 text-[15px] leading-[1.5] text-[#4b4f58]">
        <input
          type="checkbox"
          checked={saved}
          onChange={(e) => setSaved(e.target.checked)}
          className="mt-1 h-4 w-4 accent-[#002691]"
        />
        Ich habe die Codes an einem sicheren Ort gespeichert.
      </label>
      <PrimaryButton type="button" disabled={!saved} onClick={onContinue}>
        Weiter zum Kanzleiportal
      </PrimaryButton>
    </StepCard>
  );
}
