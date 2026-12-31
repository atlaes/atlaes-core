'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import {
  getFirmCase,
  getFirmCorrespondenceDownload,
  getFirmMe,
  getFirmDownload,
  recordFirmEvent,
  setFirmReference,
  uploadFirmCorrespondence,
  type FirmCaseDetail,
  type FirmCopyField,
} from '@/lib/law-firm-api';
import { Spinner } from '@/components/ui';
import {
  Chip,
  CopyIcon,
  DataRow,
  DateInput,
  Note,
  PillButton,
  PortalCard,
  PortalColumn,
  PortalField,
  copyText,
  portalInputClass,
} from '@/components/portal/ui';
import { DATA_CHECK, DATA_CORRECTED } from '@/lib/portal/correction-texts';
import {
  DO_NOT_SEND,
  caseState,
  referenceChanged,
} from '@/lib/portal/case-state';
import { ReloadButton } from '@/components/portal/reload-button';
import { PaperOriginalsSection } from '@/components/portal-cases/PaperOriginalsSection';
import { postingWaitsForOriginals } from '@/lib/portal/originals-texts';
import {
  AZ_DUPLICATE,
  DOCUMENT_UNAVAILABLE,
  LOAD_FAILED,
  PACK_FAILED,
  SAVE_FAILED,
  downloadStopText,
  missingDataAction,
  portalError,
} from '@/lib/portal/errors';
import {
  count,
  fmtBytes,
  fmtDate,
  fmtDateTime,
  todayBerlin,
} from '@/lib/portal/format';
import {
  earlierDownloads,
  identifierLabel,
  missingDataText,
  packContentLabels,
} from '@/lib/portal/labels';

/**
 * Case screen of the law-firm portal (Figma section A; wording from the
 * launch handover, chapter 11). The firm copies the data into its own
 * software, saves its Aktenzeichen (any format, up to 100 characters),
 * downloads the pack and records the posting date. A changed Aktenzeichen
 * replaces the pack until the application is posted. After the posting
 * date is saved the case stays for 24 hours.
 */

const AZ_MAX_LENGTH = 100;
const REDOWNLOAD_HOURS = 24;

type Claim = FirmCaseDetail['claim'];

export default function PortalCasePage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const [azEditing, setAzEditing] = useState(false);
  const [azValue, setAzValue] = useState('');
  const [azError, setAzError] = useState<string | null>(null);
  const [subDate, setSubDate] = useState('');
  const [subError, setSubError] = useState<string | null>(null);
  // Saving the submission date hides the case server-side; keep showing
  // the "submitted" screen (Figma 05) from the cached detail.
  const [submittedLocal, setSubmittedLocal] = useState<{
    date: string;
    savedAt: Date;
  } | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  // 'all' or a copy-field key; 'fail' when the browser blocks copying.
  const [copied, setCopied] = useState<string | null>(null);

  const caseQuery = useQuery({
    queryKey: ['firm-case', id],
    queryFn: () => getFirmCase(id),
    enabled: !!id,
    retry: false,
  });

  // Same query as the portal layout.
  const meQuery = useQuery({ queryKey: ['firm-me'], queryFn: getFirmMe });

  const refreshLists = () => {
    queryClient.invalidateQueries({ queryKey: ['firm-claims'] });
    queryClient.invalidateQueries({ queryKey: ['firm-summary'] });
  };

  const azMutation = useMutation({
    mutationFn: (v: string) => setFirmReference(id, v),
    onSuccess: () => {
      setAzEditing(false);
      setAzError(null);
      queryClient.invalidateQueries({ queryKey: ['firm-case', id] });
      refreshLists();
    },
    onError: (e) => setAzError(portalError(e, SAVE_FAILED)),
  });

  const submitMutation = useMutation({
    mutationFn: (date: string) =>
      recordFirmEvent(id, {
        event: 'submitted',
        date,
        packVersion: caseQuery.data?.claim.pack?.version ?? null,
      }),
    onSuccess: (_r, date) => {
      setSubmittedLocal({ date, savedAt: new Date() });
      setSubError(null);
      // Still visible for the 24-hour re-download window.
      queryClient.invalidateQueries({ queryKey: ['firm-case', id] });
      refreshLists();
    },
    onError: (e) => setSubError(portalError(e, SAVE_FAILED)),
  });

  const open = async (
    fn: () => Promise<{ downloadUrl: string | null }>,
    failed = PACK_FAILED
  ) => {
    setDownloadError(null);
    try {
      const r = await fn();
      if (r.downloadUrl) {
        window.open(r.downloadUrl, '_blank', 'noopener');
        const refresh = () =>
          queryClient.invalidateQueries({ queryKey: ['firm-case', id] });
        refresh();
        // The download counts once the new tab has fetched the file.
        window.addEventListener('focus', refresh, { once: true });
      } else {
        setDownloadError(DOCUMENT_UNAVAILABLE);
      }
    } catch (e) {
      setDownloadError(portalError(e, failed));
    }
  };

  if (caseQuery.isLoading) return <Spinner full />;
  if (caseQuery.error || !caseQuery.data) {
    const status = (
      caseQuery.error as { response?: { status?: number } } | null
    )?.response?.status;
    const gone = status === 404;
    return (
      <PortalColumn>
        <BackLink />
        <h1 className="text-[32px] font-extrabold leading-[1.15] tracking-[-0.32px] text-[#181818]">
          {gone ? 'Mandat nicht verfügbar' : 'Mandat'}
        </h1>
        <p className="text-[15px] leading-[1.5] text-[#4b4f58]">
          {gone
            ? 'Dieses Mandat ist für Ihre Kanzlei nicht mehr freigegeben. Falls Sie es noch einmal benötigen, wenden Sie sich bitte an ATLAES.'
            : portalError(caseQuery.error, LOAD_FAILED)}
        </p>
        {!gone && (
          <PillButton
            variant="outline"
            size="md"
            className="self-start"
            onClick={() => caseQuery.refetch()}
          >
            Erneut versuchen
          </PillButton>
        )}
      </PortalColumn>
    );
  }

  const { claim, events, correspondence } = caseQuery.data;
  const canUploadLetters = !!meQuery.data?.membership.rights?.letters;
  const isBav = claim.caseType === 'bav_cashout';
  const az = claim.lawFirmRef;
  const azValid = claim.aktenzeichenValid ?? !!az?.trim();
  const submittedDate = submittedLocal?.date ?? claim.firmSubmittedAt ?? null;
  const isSubmitted = !!submittedDate;
  const rereleased = claim.visibility === 'rereleased';
  const releasedAt = claim.releasedAt ?? claim.assignedAt;

  // End of the firm's access: 24 hours after the first save, or later when
  // ATLAES opened the case again.
  const availableUntil =
    claim.availableUntil ??
    claim.redownloadUntil ??
    (submittedLocal
      ? new Date(
          submittedLocal.savedAt.getTime() + REDOWNLOAD_HOURS * 3600_000
        ).toISOString()
      : null);
  const blocked = isSubmitted ? null : (claim.blocked ?? null);
  // No pack for an ended claim, also after its posting date is recorded.
  const stopped = !!claim.packStopped;
  const inRedownloadWindow =
    !stopped &&
    !!availableUntil &&
    new Date(availableUntil).getTime() > Date.now();
  // While "Versand gesperrt" shows, the firm neither changes the number nor
  // downloads the pack. The server refuses both for either kind of stop.
  const halted = !isSubmitted && (!!blocked || !!claim.onHold);
  const azLocked = stopped || halted;
  const showAzForm = !azLocked && (!azValid || azEditing);
  const canPost =
    azValid &&
    !showAzForm &&
    claim.postingOpen !== false &&
    !postingWaitsForOriginals(claim.originals);
  const downloadAllowed =
    !halted &&
    (claim.download ? claim.download.allowed : azValid && claim.packageReady) &&
    !showAzForm &&
    (!isSubmitted || rereleased || inRedownloadWindow);
  const downloadReason = stopped
    ? 'Die Antragsunterlagen stehen für dieses Mandat nicht mehr zur Verfügung.'
    : halted
      ? 'Die Antragsunterlagen stehen zurzeit nicht zum Download bereit.'
      : !azValid || showAzForm
        ? 'Bitte speichern Sie zuerst das Aktenzeichen.'
        : claim.download && !claim.download.allowed
          ? downloadStopText(claim.download.reason)
          : null;
  const stateInput = {
    lawFirmRef: az,
    blocked,
    onHold: claim.onHold,
    downloadedAt: claim.downloadedAt,
    packFrozen: claim.pack?.frozen,
    firmSubmittedAt: submittedDate,
    availableUntil,
    originals: claim.originals,
  };
  const state = caseState(stateInput);

  const azSavedAt = events.find((e) => e.event === 'reference_set')?.createdAt;
  const submittedEvent = events.find((e) => e.event === 'submitted');
  const downloads = caseQuery.data.downloads ?? [];
  const moreDownloads = earlierDownloads(
    downloads.length,
    caseQuery.data.downloadsTotal
  );
  const packLabels = packContentLabels(claim);
  const incoming = correspondence.filter((c) => c.direction === 'provider_in');

  const reload = () => {
    setAzError(null);
    setSubError(null);
    setDownloadError(null);
    caseQuery.refetch();
    refreshLists();
  };

  const saveAz = (e: React.FormEvent) => {
    e.preventDefault();
    const v = azValue.trim();
    if (!v) {
      setAzError('Bitte geben Sie ein Aktenzeichen ein.');
      return;
    }
    azMutation.mutate(v);
  };

  const saveSubmission = (e: React.FormEvent) => {
    e.preventDefault();
    if (!subDate) {
      setSubError('Bitte geben Sie ein gültiges Versanddatum ein.');
      return;
    }
    if (subDate > todayBerlin()) {
      setSubError('Das Versanddatum darf nicht in der Zukunft liegen.');
      return;
    }
    submitMutation.mutate(subDate);
  };

  const rows = caseDataRows(claim, isSubmitted);
  const copy = async (key: string, text: string) => {
    const ok = await copyText(text);
    setCopied(ok ? key : 'fail');
    window.setTimeout(() => setCopied(null), 2500);
  };
  // Values only, one per line, in the order shown (multi-line values such
  // as the mailing address collapse to one line).
  const copyAll = () =>
    copy(
      'all',
      rows
        .map((r) => r.copy ?? '')
        .join('\n')
        .replace(/\n+$/, '')
    );

  const caseData = (
    <PortalCard
      title="Mandantendaten"
      action={
        <PillButton variant="outline" size="sm" onClick={copyAll}>
          {copied === 'all' ? (
            <>
              <CopyIcon /> Kopiert
            </>
          ) : (
            'Alle Daten kopieren'
          )}
        </PillButton>
      }
    >
      <dl className="flex w-full flex-col gap-3">
        {rows.map((r) => (
          <DataRow
            key={r.key}
            label={r.label}
            value={
              r.value ? (
                <span className="flex items-start justify-between gap-3">
                  <span className="min-w-0">{r.value}</span>
                  {r.copy && (
                    <button
                      type="button"
                      onClick={() => copy(r.key, r.copy!)}
                      title={`${r.label} kopieren`}
                      aria-label={`${r.label} kopieren`}
                      className="flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[12px] font-semibold text-[#8c8c8c] hover:bg-[#f1f1f1] hover:text-[#002691]"
                    >
                      {copied === r.key ? 'Kopiert' : <CopyIcon />}
                    </button>
                  )}
                </span>
              ) : null
            }
          />
        ))}
      </dl>
      {copied === 'fail' && (
        <Note tone="error">
          Kopieren fehlgeschlagen. Bitte kopieren Sie den Wert manuell.
        </Note>
      )}
    </PortalCard>
  );

  const packContents = packLabels.length > 0 && (
    <PortalCard title="Enthaltene Dokumente">
      <ol className="flex w-full flex-col gap-2.5 leading-[1.5]">
        {packLabels.map((label, i) => (
          <li key={`${i}-${label}`} className="flex w-full items-start gap-2.5">
            <span className="w-4 shrink-0 text-[12px] font-bold leading-[21px] text-[#5e8cd9]">
              {String(i + 1).padStart(2, '0')}
            </span>
            <span className="min-w-0 flex-1 text-[14px] text-[#181818]">
              {label}
            </span>
          </li>
        ))}
      </ol>
    </PortalCard>
  );

  const downloadsCard =
    downloads.length > 0 ? (
      <PortalCard title="Downloads">
        <ul className="flex w-full flex-col leading-[1.5]">
          {downloads.map((d, i) => (
            <li
              key={d.id}
              className={`flex flex-col gap-0.5 py-2.5 ${i > 0 ? 'border-t border-[#f1f1f1]' : ''}`}
            >
              <span className="text-[13px] font-semibold text-[#181818]">
                Antragsunterlagen
                {d.lawFirmRef ? ` · AZ ${d.lawFirmRef}` : ''}
              </span>
              <span className="break-words text-[12px] text-[#8c8c8c]">
                {[fmtDateTime(d.createdAt), d.by].filter(Boolean).join(' · ')}
              </span>
            </li>
          ))}
        </ul>
        {moreDownloads && (
          <p className="text-[12px] leading-[1.5] text-[#8c8c8c]">
            {moreDownloads}
          </p>
        )}
        {!isSubmitted && (
          <Note>
            Jeder Download wird protokolliert (Benutzer, Zeit, IP-Adresse).
          </Note>
        )}
      </PortalCard>
    ) : null;

  return (
    <PortalColumn>
      <BackLink />

      {isSubmitted && (
        <div className="flex w-full items-center gap-3 rounded-[12px] bg-[#fbefc7] px-5 py-3.5 leading-[1.4] text-[#6b4d00]">
          <span aria-hidden className="text-[12px]">
            ●
          </span>
          <p className="flex-1 text-[15px] font-semibold">
            {submittedLocal && availableUntil
              ? `Versanddatum gespeichert. Der Antrag ist noch bis ${fmtDateTime(availableUntil)} verfügbar.`
              : [state.label, state.detail].filter(Boolean).join(' · ')}
          </p>
        </div>
      )}

      {state.kind === 'stopped' && (
        <div
          role="alert"
          className="flex w-full flex-col gap-1 rounded-[12px] bg-[#fdecea] px-5 py-3.5 leading-[1.5] text-[#b42318]"
        >
          <p className="text-[16px] font-bold">
            {state.label} · {state.detail ?? DO_NOT_SEND}
          </p>
          <p className="text-[14px]">
            {blocked
              ? 'Falls Sie den Antrag bereits versandt haben, tragen Sie bitte unten das Versanddatum ein.'
              : claim.dataCheck
                ? DATA_CHECK
                : 'Falls Sie den Antrag bereits versandt haben, teilen Sie ATLAES bitte das Versanddatum mit.'}
          </p>
        </div>
      )}

      <header className="flex flex-col items-start gap-2.5">
        <Chip tone={state.tone}>{state.label}</Chip>
        <h1 className="text-[32px] font-extrabold leading-[1.15] tracking-[-0.32px] text-[#181818]">
          {claim.claimant.name ?? 'Name fehlt'}
        </h1>
        <p className="text-[15px] leading-[1.5] text-[#4b4f58]">
          Freigegeben am {fmtDate(releasedAt)}
          {az ? ` · AZ ${az}` : ''}
        </p>
      </header>

      <div className="flex w-full flex-col items-start gap-8 lg:flex-row">
        {/* Main column */}
        <div className="flex w-full min-w-0 flex-col gap-6 lg:w-[640px] lg:shrink-0">
          {isSubmitted ? (
            <>
              <PortalCard title="Antragsunterlagen">
                <div className="flex w-full flex-wrap items-center gap-4 rounded-[12px] bg-[#f1f1f1] px-5 py-4">
                  <span className="flex h-11 w-9 shrink-0 items-center justify-center rounded-[6px] border border-[#c6c6c6] bg-white text-[9px] font-bold leading-none text-[#002691]">
                    PDF
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5 leading-[1.4]">
                    <span className="text-[15px] font-semibold text-[#181818]">
                      Versandte Fassung
                    </span>
                    <span className="truncate text-[13px] text-[#8c8c8c]">
                      {packSummary(claim)}
                    </span>
                  </div>
                  <PillButton
                    variant="outline"
                    size="sm"
                    disabled={!downloadAllowed}
                    onClick={() => open(() => getFirmDownload(id, 'package'))}
                  >
                    Herunterladen
                  </PillButton>
                </div>
                {downloadError && <Note tone="error">{downloadError}</Note>}
                <ReloadButton message={downloadError} onReload={reload} />
                {inRedownloadWindow && (
                  <Note>Verfügbar bis {fmtDateTime(availableUntil)}</Note>
                )}
              </PortalCard>

              <PortalCard title="Versand">
                <div className="flex w-full flex-col gap-6 sm:flex-row">
                  <ReadonlyField
                    label="Versanddatum"
                    value={fmtDate(submittedDate)}
                  />
                  <ReadonlyField label="Aktenzeichen (AZ)" value={az ?? ''} />
                </div>
                <Note>
                  Gespeichert am{' '}
                  {fmtDateTime(
                    submittedLocal?.savedAt ??
                      claim.submissionSavedAt ??
                      submittedEvent?.createdAt
                  )}
                  {submittedLocal && user?.email ? ` · ${user.email}` : ''}
                </Note>
              </PortalCard>

              {caseData}
            </>
          ) : (
            <>
              {caseData}

              <PortalCard title="Aktenzeichen (AZ)">
                {showAzForm ? (
                  <form
                    onSubmit={saveAz}
                    className="flex w-full flex-col gap-5"
                    noValidate
                  >
                    <div className="flex w-full flex-col gap-3 sm:flex-row sm:items-center">
                      <PortalField
                        label="Aktenzeichen (AZ)"
                        htmlFor="az-input"
                        hint={
                          azError ? (
                            <span className="text-[#b42318]">{azError}</span>
                          ) : (
                            'Bitte tragen Sie das Aktenzeichen aus Ihrer Kanzleisoftware ein.'
                          )
                        }
                      >
                        <input
                          id="az-input"
                          value={azValue}
                          onChange={(e) => {
                            setAzValue(e.target.value);
                            setAzError(null);
                          }}
                          maxLength={AZ_MAX_LENGTH}
                          spellCheck={false}
                          autoComplete="off"
                          aria-invalid={!!azError}
                          className={portalInputClass}
                        />
                      </PortalField>
                      <div className="flex gap-3">
                        <PillButton
                          type="submit"
                          disabled={azMutation.isPending}
                        >
                          {azMutation.isPending
                            ? 'Wird gespeichert …'
                            : 'Aktenzeichen speichern'}
                        </PillButton>
                        {azEditing && azValid && (
                          <PillButton
                            variant="outline"
                            onClick={() => {
                              setAzEditing(false);
                              setAzError(null);
                            }}
                          >
                            Abbrechen
                          </PillButton>
                        )}
                      </div>
                    </div>
                    <ReloadButton message={azError} onReload={reload} />
                  </form>
                ) : !azValid ? (
                  <Note>
                    Das Aktenzeichen kann zurzeit nicht eingetragen werden.
                  </Note>
                ) : (
                  <div className="flex w-full flex-wrap items-center gap-3">
                    <span className="inline-flex min-w-0 items-center gap-2 rounded-[20px] bg-[#dcecdf] py-2 pl-3.5 pr-4 font-bold leading-[1.4] text-[#1f5f31]">
                      <span className="text-[14px]">✓</span>
                      <span className="min-w-0 break-words text-[15px]">
                        Aktenzeichen {az} gespeichert
                      </span>
                    </span>
                    {azSavedAt && (
                      <span className="text-[13px] leading-[1.4] text-[#8c8c8c]">
                        {fmtDateTime(azSavedAt)}
                      </span>
                    )}
                    {!azLocked && (
                      <button
                        type="button"
                        onClick={() => {
                          setAzValue(az ?? '');
                          setAzEditing(true);
                        }}
                        className="ml-auto text-[14px] font-semibold leading-[1.4] text-[#002691] hover:underline"
                      >
                        Bearbeiten
                      </button>
                    )}
                    {claim.aktenzeichenDuplicate && (
                      <p
                        role="status"
                        className="w-full rounded-[12px] bg-[#fbefc7] px-5 py-3.5 text-[14px] font-semibold leading-[1.5] text-[#6b4d00]"
                      >
                        {AZ_DUPLICATE}
                      </p>
                    )}
                  </div>
                )}
              </PortalCard>

              <PortalCard title="Antragsunterlagen">
                {claim.dataCorrected && !halted && !stopped && (
                  <p
                    role="status"
                    className="w-full rounded-[12px] bg-[#fbefc7] px-5 py-3.5 text-[14px] font-semibold leading-[1.5] text-[#6b4d00]"
                  >
                    {DATA_CORRECTED}
                  </p>
                )}
                {referenceChanged(stateInput, events) &&
                  !stopped &&
                  !claim.dataCorrected && (
                    <p
                      role="status"
                      className="w-full rounded-[12px] bg-[#fbefc7] px-5 py-3.5 text-[14px] font-semibold leading-[1.5] text-[#6b4d00]"
                    >
                      Das Aktenzeichen wurde geändert. Bitte laden Sie die
                      Unterlagen erneut herunter und verwenden Sie nur die neue
                      Fassung.
                    </p>
                  )}
                <div className="flex flex-col items-start gap-2">
                  <PillButton
                    disabled={!downloadAllowed}
                    onClick={() => open(() => getFirmDownload(id, 'package'))}
                  >
                    Antragsunterlagen herunterladen
                    {downloadAllowed && <span aria-hidden>→</span>}
                  </PillButton>
                  {!downloadAllowed && (
                    <Note>
                      {downloadReason ??
                        'ATLAES bereitet die Antragsunterlagen noch vor.'}
                    </Note>
                  )}
                  {claim.copyReady && downloadAllowed && (
                    <button
                      type="button"
                      onClick={() => open(() => getFirmDownload(id, 'copy'))}
                      className="text-[14px] font-semibold leading-[1.4] text-[#002691] hover:underline"
                    >
                      Kopie für die Gegenseite herunterladen (PDF)
                    </button>
                  )}
                  {downloadError && <Note tone="error">{downloadError}</Note>}
                  <ReloadButton message={downloadError} onReload={reload} />
                  {!claim.pack?.frozen &&
                    (claim.pack?.missingData.length ?? 0) > 0 && (
                      <Note tone="error">
                        Für die Antragsunterlagen fehlen noch Angaben:{' '}
                        {missingDataText(claim.pack!.missingData)}.{' '}
                        {missingDataAction(claim.pack!.missingDataReported)}
                      </Note>
                    )}
                </div>

                <PaperOriginalsSection
                  claimId={id}
                  originals={claim.originals}
                />

                <form
                  onSubmit={saveSubmission}
                  className="flex w-full flex-col gap-5"
                  noValidate
                >
                  <div
                    className={`flex w-full flex-col gap-3 ${canPost ? 'sm:flex-row sm:items-end' : ''}`}
                  >
                    <PortalField
                      label="Versanddatum"
                      htmlFor="submission-date"
                      disabled={!canPost}
                      hint={
                        subError ? (
                          <span className="text-[#b42318]">{subError}</span>
                        ) : isBav ? (
                          'An welchem Tag haben Sie den Antrag versandt?'
                        ) : (
                          'An welchem Tag haben Sie den Antrag an die Rentenversicherung versandt?'
                        )
                      }
                    >
                      <DateInput
                        id="submission-date"
                        value={subDate}
                        onChange={(iso) => {
                          setSubDate(iso);
                          setSubError(null);
                        }}
                        disabled={!canPost}
                        aria-invalid={!!subError}
                        className={`${portalInputClass} ${!canPost ? 'bg-[#f1f1f1]' : ''}`}
                      />
                    </PortalField>
                    <PillButton
                      type="submit"
                      className={`self-start ${canPost ? 'sm:self-end' : ''}`}
                      disabled={!canPost || submitMutation.isPending}
                    >
                      {submitMutation.isPending
                        ? 'Wird gespeichert …'
                        : 'Versanddatum speichern'}
                    </PillButton>
                  </div>
                  <ReloadButton message={subError} onReload={reload} />
                </form>
              </PortalCard>
            </>
          )}
        </div>

        {/* Rail */}
        <aside className="flex w-full min-w-0 flex-1 flex-col gap-6">
          {isSubmitted ? (
            <>
              {downloadsCard}
              {canUploadLetters && claim.caseType !== 'drv_refund' && (
                <ReturnChannelCard
                  claimId={id}
                  isBav={isBav}
                  incoming={incoming}
                  onOpen={open}
                  onUploaded={() =>
                    queryClient.invalidateQueries({
                      queryKey: ['firm-case', id],
                    })
                  }
                />
              )}
            </>
          ) : (
            <>
              {azValid && !showAzForm && downloadsCard}
              {packContents}
            </>
          )}
        </aside>
      </div>
    </PortalColumn>
  );
}

// ---------------------------------------------------------------------------

function BackLink() {
  return (
    <Link
      href="/portal"
      className="self-start text-[14px] font-semibold leading-[1.4] text-[#002691] hover:underline"
    >
      ← Zurück zum Postausgang
    </Link>
  );
}

function ReadonlyField({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      <span className="text-[13px] font-semibold leading-[1.4] text-[#8c8c8c]">
        {label}
      </span>
      <div className="flex h-[52px] items-center rounded-[10px] border border-[#c6c6c6] bg-[#f1f1f1] px-4 text-[15px] leading-[1.4] text-[#8c8c8c]">
        {value || '—'}
      </div>
    </div>
  );
}

function counterparty(claim: Claim): {
  label: string;
  name: string | null;
  mailing: string[];
} {
  const { bav } = claim;
  if (claim.caseType === 'bav_cashout') {
    const employer = bav.addresseeType === 'employer';
    const r = bav.recipient;
    return {
      label: employer
        ? 'Zuständiger Arbeitgeber'
        : 'Zuständiger Versorgungsträger',
      name: (employer ? bav.employerName : bav.providerName) ?? r.name,
      mailing: [
        r.name,
        r.department,
        r.street,
        [r.postalCode, r.city].filter(Boolean).join(' '),
      ].filter((l): l is string => !!l),
    };
  }
  const recipient = claim.pack?.manifest?.recipient;
  return {
    label: 'Empfänger',
    name: recipient?.carrierName ?? bav.drvOffice,
    mailing: recipient?.mailingAddress ?? [],
  };
}

interface CaseRow {
  key: string;
  label: string;
  /** What the row shows. */
  value: React.ReactNode;
  /** What its copy button (and "Copy all") copies; null = nothing. */
  copy: string | null;
}

const fieldRow = (f: FirmCopyField): CaseRow => ({
  key: f.key,
  label: f.label,
  value: f.value ? (
    <span className="whitespace-pre-line">{f.value}</span>
  ) : null,
  copy: f.value?.trim() ? f.value.trim() : null,
});

/** Fallback for an API without `copyFields` (older backend). */
function fallbackCopyFields(claim: Claim) {
  const c = claim.claimant;
  const f = (key: string, label: string, value: string | null) => ({
    key,
    label,
    value,
  });
  return {
    address: [
      f('firstName', 'Vorname', c.firstName),
      f('lastName', 'Nachname', c.lastName),
      f('street', 'Straße', c.address.line1),
      f('houseNumber', 'Hausnummer', null),
      f('postalCode', 'PLZ', c.address.postalCode),
      f('city', 'Ort', c.address.city),
      f('country', 'Land', c.address.country),
    ],
    details: [
      f('dateOfBirth', 'Geburtsdatum', c.dateOfBirth),
      f('nationality', 'Staatsangehörigkeit', c.nationality),
      ...(claim.caseIdentifier
        ? [
            f(
              'identifier',
              identifierLabel(claim.caseIdentifier.label),
              claim.caseIdentifier.value
            ),
          ]
        : []),
    ],
    german: [f('aktenzeichen', 'Aktenzeichen (AZ)', claim.lawFirmRef)],
  };
}

/**
 * Rows of the Mandantendaten in the order of the launch handover (chapter
 * 11). After posting only the names, the identifier and the recipient
 * remain.
 */
function caseDataRows(claim: Claim, compact: boolean): CaseRow[] {
  const fields = claim.copyFields ?? fallbackCopyFields(claim);
  const cp = counterparty(claim);
  // DRV cases carry the insurance carrier in the copy fields.
  const hasCarrier = fields.details.some((f) => f.key === 'carrier');
  const office: CaseRow[] = hasCarrier
    ? []
    : [
        { key: 'office', label: cp.label, value: cp.name, copy: cp.name },
        {
          key: 'mailing',
          label: 'Versandanschrift',
          value:
            cp.mailing.length > 0 ? (
              <>
                {cp.mailing.map((l, i) => (
                  <span key={i} className="block">
                    {l}
                  </span>
                ))}
              </>
            ) : null,
          copy: cp.mailing.length > 0 ? cp.mailing.join(', ') : null,
        },
      ];
  if (compact) {
    return [
      ...fields.address
        .filter((f) => f.key === 'firstName' || f.key === 'lastName')
        .map(fieldRow),
      ...fields.details
        .filter((f) =>
          ['identifier', 'carrier', 'carrierAddress'].includes(f.key)
        )
        .map(fieldRow),
      ...office,
    ];
  }
  return [
    ...fields.address.map(fieldRow),
    ...fields.details.map(fieldRow),
    ...office,
    ...fields.german.map(fieldRow),
  ];
}

function packSummary(claim: Claim): string {
  const m = claim.pack?.manifest;
  const parts = [
    `Erstellt am ${fmtDateTime(claim.pack?.generatedAt ?? m?.generatedAt ?? claim.downloadedAt)}`,
  ];
  if (claim.lawFirmRef) parts.push(`AZ ${claim.lawFirmRef}`);
  const docs = claim.pack?.documents;
  if (docs?.length)
    parts.push(`${count(docs.length, 'Dokument', 'Dokumente')}, 1 PDF`);
  return parts.join(' · ');
}

function ReturnChannelCard({
  claimId,
  isBav,
  incoming,
  onOpen,
  onUploaded,
}: {
  claimId: string;
  isBav: boolean;
  incoming: FirmCaseDetail['correspondence'];
  onOpen: (
    fn: () => Promise<{ downloadUrl: string | null }>,
    failed?: string
  ) => void;
  onUploaded: () => void;
}) {
  const [openForm, setOpenForm] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [received, setReceived] = useState(todayBerlin());
  const [note, setNote] = useState('');
  const [uploaded, setUploaded] = useState<FirmCaseDetail['correspondence']>(
    []
  );

  const upload = useMutation({
    mutationFn: (f: File) =>
      uploadFirmCorrespondence(claimId, f, {
        note: note.trim() || undefined,
        receivedDate: received || undefined,
      }),
    onSuccess: (item) => {
      setUploaded((u) => [item, ...u]);
      setFile(null);
      setNote('');
      setReceived(todayBerlin());
      setOpenForm(false);
      onUploaded();
    },
  });

  const letters = [
    ...uploaded,
    ...incoming.filter((c) => !uploaded.some((u) => u.id === c.id)),
  ];

  return (
    <PortalCard title="Schreiben zu diesem Mandat">
      <p className="text-[14px] leading-[1.5] text-[#4b4f58]">
        {isBav
          ? 'Laden Sie hier Schreiben des Versorgungsträgers oder Arbeitgebers zu diesem Mandat hoch. Bitte fassen Sie alle Seiten eines Dokuments in einer Datei zusammen.'
          : 'Laden Sie hier Schreiben und Bescheide der Deutschen Rentenversicherung zu diesem Mandat hoch. Bitte fassen Sie alle Seiten eines Dokuments in einer Datei zusammen.'}
      </p>
      <p className="text-[13px] leading-[1.5] text-[#4b4f58]">
        Schreiben zu mehreren Mandaten?{' '}
        <Link
          href="/portal/letters"
          className="font-semibold text-[#002691] hover:underline"
        >
          Zum Posteingang
        </Link>
      </p>

      {letters.length > 0 && (
        <ul className="flex w-full flex-col">
          {letters.map((c, i) => (
            <li
              key={c.id}
              className={`flex items-start justify-between gap-3 py-2.5 ${i > 0 ? 'border-t border-[#f1f1f1]' : ''}`}
            >
              <div className="min-w-0 leading-[1.5]">
                <p className="truncate text-[13px] font-semibold text-[#181818]">
                  {c.document?.fileName ?? 'Schreiben'}
                </p>
                <p className="text-[12px] text-[#8c8c8c]">
                  Eingang am {fmtDate(c.receivedDate ?? c.createdAt)}
                  {c.document ? ` · ${fmtBytes(c.document.fileSize)}` : ''}
                </p>
              </div>
              {c.document && (
                <button
                  type="button"
                  onClick={() =>
                    onOpen(
                      () => getFirmCorrespondenceDownload(claimId, c.id),
                      DOCUMENT_UNAVAILABLE
                    )
                  }
                  className="shrink-0 text-[13px] font-semibold text-[#002691] hover:underline"
                >
                  Ansehen
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {openForm ? (
        <form
          className="flex w-full flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (file) upload.mutate(file);
          }}
        >
          <PortalField
            label="PDF, JPG oder PNG · Max. 10 MB"
            htmlFor="letter-file"
          >
            {/* The browser's own file field speaks the browser's language. */}
            <label className="flex cursor-pointer flex-wrap items-center gap-3 rounded-full text-[13px] text-[#4b4f58] focus-within:ring-2 focus-within:ring-[#5e8cd9]">
              <span className="rounded-full border border-[#002691] bg-white px-4 py-1.5 font-bold text-[#002691]">
                Datei auswählen
              </span>
              <span className="min-w-0 break-all">
                {file?.name ?? 'Keine Datei ausgewählt'}
              </span>
              <input
                id="letter-file"
                type="file"
                accept="application/pdf,image/jpeg,image/png"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                className="sr-only"
              />
            </label>
          </PortalField>
          <PortalField label="Eingangsdatum" htmlFor="letter-received">
            <DateInput
              id="letter-received"
              value={received}
              onChange={setReceived}
              className={portalInputClass}
            />
          </PortalField>
          <PortalField label="Vermerk (optional)" htmlFor="letter-note">
            <textarea
              id="letter-note"
              rows={2}
              maxLength={1000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className={`${portalInputClass} h-auto py-3`}
            />
          </PortalField>
          {upload.isError && (
            <Note tone="error">
              {portalError(
                upload.error,
                `${file?.name ?? 'Die Datei'} konnte nicht hochgeladen werden. Bitte versuchen Sie es erneut.`
              )}
            </Note>
          )}
          <div className="flex flex-wrap gap-3">
            <PillButton
              type="submit"
              size="md"
              disabled={
                !file ||
                !received ||
                received > todayBerlin() ||
                upload.isPending
              }
            >
              {upload.isPending ? 'Wird hochgeladen …' : 'Hochladen'}
            </PillButton>
            <PillButton
              variant="outline"
              size="md"
              onClick={() => setOpenForm(false)}
            >
              Abbrechen
            </PillButton>
          </div>
        </form>
      ) : (
        <PillButton
          variant="outline"
          size="md"
          className="self-start"
          onClick={() => setOpenForm(true)}
        >
          Schreiben hochladen
        </PillButton>
      )}
    </PortalCard>
  );
}
