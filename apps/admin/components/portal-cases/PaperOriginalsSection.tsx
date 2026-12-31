'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { confirmOriginals, reportOriginals } from '@/lib/paper-originals-api';
import { SAVE_FAILED, portalError } from '@/lib/portal/errors';
import {
  ORIGINALS_CONFIRM,
  ORIGINALS_DATE,
  ORIGINALS_DEFECT,
  ORIGINALS_LABEL,
  ORIGINALS_RECEIVED,
  ORIGINALS_REPLACE,
  PAPER_LABELS,
  isReceiptDay,
  openPapers,
  originalsConfirmed,
  type FirmOriginals,
  type PaperKey,
} from '@/lib/portal/originals-texts';
import {
  DateInput,
  Note,
  PillButton,
  PortalField,
  portalInputClass,
} from '@/components/portal/ui';

/**
 * Two paper originals of a case: the firm records the post it received, or
 * that a paper is missing or not usable. Renders nothing for other cases.
 */
export function PaperOriginalsSection({
  claimId,
  originals,
}: {
  claimId: string;
  originals: FirmOriginals | null | undefined;
}) {
  const queryClient = useQueryClient();
  const [day, setDay] = useState('');
  const [reporting, setReporting] = useState(false);
  // Null: nothing ticked or unticked yet.
  const [ticked, setTicked] = useState<PaperKey[] | null>(null);
  const [note, setNote] = useState('');
  const open = originals ? openPapers(originals) : [];
  // Both come in one envelope at first; later the firm says which one came.
  const named =
    ticked ?? (!reporting && originals?.state === 'awaited' ? open : []);
  const save = useMutation({
    mutationFn: () =>
      reporting
        ? reportOriginals(claimId, { papers: named, receivedOn: day, note })
        : confirmOriginals(claimId, { papers: named, receivedOn: day }),
    onSuccess: () => {
      setDay('');
      setReporting(false);
      setTicked(null);
      setNote('');
      queryClient.invalidateQueries({ queryKey: ['firm-case', claimId] });
      queryClient.invalidateQueries({ queryKey: ['firm-claims'] });
    },
  });
  if (!originals) return null;
  const received = originals.state === 'received';
  const valid = isReceiptDay(day) && named.length > 0;

  return (
    <div className="flex w-full flex-col gap-4 rounded-[12px] border border-[#c6c6c6] px-5 py-4">
      <p className="text-[14px] font-semibold leading-[1.5] text-[#181818]">
        {ORIGINALS_REPLACE}
      </p>
      {originals.state === 'incomplete' && (
        <Note tone="error">{ORIGINALS_DEFECT}</Note>
      )}
      {received && originals.receivedOn && (
        <p className="self-start rounded-[20px] bg-[#dcecdf] px-3.5 py-2 text-[15px] font-bold leading-[1.4] text-[#1f5f31]">
          {originalsConfirmed(originals.receivedOn)}
        </p>
      )}
      {!received &&
        PAPER_LABELS.map(([key, label]) => {
          const day = originals.papers[key].receivedOn;
          return (
            day && (
              <p key={key} className="text-[14px] text-[#1f5f31]">
                {label}: {originalsConfirmed(day)}
              </p>
            )
          );
        })}
      {(!received || reporting) && (
        <form
          className="flex w-full flex-col gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) save.mutate();
          }}
        >
          <p className="text-[15px] font-bold leading-[1.4] text-[#181818]">
            {reporting ? ORIGINALS_LABEL.incomplete : ORIGINALS_RECEIVED}
          </p>
          <div className="flex flex-col gap-2 text-[14px] text-[#181818]">
            {PAPER_LABELS.filter(([k]) => reporting || open.includes(k)).map(
              ([key, label]) => (
                <label key={key} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={named.includes(key)}
                    onChange={(e) =>
                      setTicked(
                        e.target.checked
                          ? [...named, key]
                          : named.filter((k) => k !== key)
                      )
                    }
                  />
                  {label}
                </label>
              )
            )}
          </div>
          <PortalField label={ORIGINALS_DATE} htmlFor="originals-date">
            <DateInput
              id="originals-date"
              value={day}
              onChange={setDay}
              className={portalInputClass}
            />
          </PortalField>
          {reporting && (
            <PortalField label="Vermerk (optional)" htmlFor="originals-note">
              <input
                id="originals-note"
                value={note}
                maxLength={1000}
                onChange={(e) => setNote(e.target.value)}
                className={portalInputClass}
              />
            </PortalField>
          )}
          {save.isError && (
            <Note tone="error">{portalError(save.error, SAVE_FAILED)}</Note>
          )}
          <div className="flex flex-wrap gap-3">
            <PillButton type="submit" disabled={!valid || save.isPending}>
              {save.isPending
                ? 'Wird gespeichert …'
                : reporting
                  ? 'Speichern'
                  : ORIGINALS_CONFIRM}
            </PillButton>
            {reporting && (
              <PillButton
                variant="outline"
                onClick={() => {
                  setReporting(false);
                  setTicked(null);
                  save.reset();
                }}
              >
                Abbrechen
              </PillButton>
            )}
          </div>
        </form>
      )}
      {!reporting && (
        <button
          type="button"
          onClick={() => {
            setReporting(true);
            setTicked(null);
            save.reset();
          }}
          className="self-start text-[14px] font-semibold leading-[1.4] text-[#002691] hover:underline"
        >
          {ORIGINALS_LABEL.incomplete}
        </button>
      )}
    </div>
  );
}
