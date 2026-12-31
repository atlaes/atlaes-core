'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  confirmByReference,
  getFirmOriginalsActive,
} from '@/lib/paper-originals-api';
import { SAVE_FAILED, portalError } from '@/lib/portal/errors';
import {
  ORIGINALS_CONFIRM,
  ORIGINALS_DATE,
  ORIGINALS_RECEIVED,
  ORIGINALS_REFERENCE,
  PAPER_LABELS,
  isReceiptDay,
  originalsConfirmed,
  type PaperKey,
} from '@/lib/portal/originals-texts';
import {
  DateInput,
  Note,
  PillButton,
  PortalCard,
  PortalField,
  portalInputClass,
} from '@/components/portal/ui';

/**
 * An envelope for a case that is not in the Postausgang yet, by the
 * reference on it. The firm says which papers were in it. The answer never says whether there is such a case.
 */
export function EarlyOriginalsCard() {
  const active = useQuery({
    queryKey: ['firm-originals-active'],
    queryFn: getFirmOriginalsActive,
    retry: false,
  });
  const [reference, setReference] = useState('');
  const [day, setDay] = useState('');
  const [papers, setPapers] = useState<PaperKey[]>([]);
  const [done, setDone] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      confirmByReference({ reference, papers, receivedOn: day }),
    onSuccess: () => {
      setDone(day);
      setReference('');
      setDay('');
      setPapers([]);
    },
  });
  if (!active.data) return null;
  const valid = !!reference.trim() && papers.length > 0 && isReceiptDay(day);
  return (
    <PortalCard title={ORIGINALS_RECEIVED}>
      <form
        className="flex w-full flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) save.mutate();
        }}
      >
        <div className="flex w-full flex-col gap-4 sm:flex-row">
          <PortalField label={ORIGINALS_REFERENCE} htmlFor="early-reference">
            <input
              id="early-reference"
              value={reference}
              maxLength={40}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => {
                setReference(e.target.value);
                setDone(null);
              }}
              className={portalInputClass}
            />
          </PortalField>
          <PortalField label={ORIGINALS_DATE} htmlFor="early-date">
            <DateInput
              id="early-date"
              value={day}
              onChange={setDay}
              className={portalInputClass}
            />
          </PortalField>
        </div>
        <div className="flex flex-col gap-2 text-[14px] text-[#181818]">
          {PAPER_LABELS.map(([key, label]) => (
            <label key={key} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={papers.includes(key)}
                onChange={(e) => {
                  setPapers(
                    e.target.checked
                      ? [...papers, key]
                      : papers.filter((k) => k !== key)
                  );
                  setDone(null);
                }}
              />
              {label}
            </label>
          ))}
        </div>
        {save.isError && (
          <Note tone="error">{portalError(save.error, SAVE_FAILED)}</Note>
        )}
        {done && <p role="status">{originalsConfirmed(done)}</p>}
        <PillButton
          type="submit"
          className="self-start"
          disabled={!valid || save.isPending}
        >
          {save.isPending ? 'Wird gespeichert …' : ORIGINALS_CONFIRM}
        </PillButton>
      </form>
    </PortalCard>
  );
}
