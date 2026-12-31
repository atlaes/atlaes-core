'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  downloadFirmRefiling,
  getFirmRefilings,
  recordFirmRefilingPosted,
  type FirmRefiling,
} from '@/lib/refilings-api';
import { DO_NOT_SEND } from '@/lib/portal/case-state';
import {
  LOAD_FAILED,
  PACK_FAILED,
  SAVE_FAILED,
  portalError,
} from '@/lib/portal/errors';
import {
  DateInput,
  Note,
  PillButton,
  PortalCard,
  PortalColumn,
  PortalField,
  portalInputClass,
} from '@/components/portal/ui';

const KEY = ['firm-refilings'];

/**
 * Second applications ATLAES released (backend services/refilings). Nothing
 * is shown without one. Only wording the portal already uses: there is no
 * approved German name for a second application yet.
 */
export function RefilingFiles() {
  const query = useQuery({ queryKey: KEY, queryFn: getFirmRefilings });
  if (query.isError)
    return (
      <PortalColumn>
        <Note tone="error">{portalError(query.error, LOAD_FAILED)}</Note>
      </PortalColumn>
    );
  if (!query.data?.length) return null;
  return (
    <PortalColumn>
      {query.data.map((r) => (
        <RefilingFile key={r.claimId} r={r} />
      ))}
    </PortalColumn>
  );
}

function RefilingFile({ r }: { r: FirmRefiling }) {
  const queryClient = useQueryClient();
  const [date, setDate] = useState('');
  const refresh = () => queryClient.invalidateQueries({ queryKey: KEY });
  const file = useMutation({
    mutationFn: () => downloadFirmRefiling(r),
    onSettled: refresh,
  });
  const posted = useMutation({
    mutationFn: () => recordFirmRefilingPosted(r.claimId, date),
    onSettled: refresh,
  });
  const field = `refiling-${r.claimId}`;
  return (
    <PortalCard title={[r.name, r.lawFirmRef].filter(Boolean).join(' · ')}>
      {r.blocked ? (
        <Note tone="error">{DO_NOT_SEND}</Note>
      ) : (
        <>
          <ul className="list-disc pl-5 text-[13px] leading-[1.5] text-[#4b4f58]">
            {r.contents.map((name, i) => (
              <li key={i}>{name}</li>
            ))}
          </ul>
          <PillButton
            size="md"
            className="self-start"
            disabled={file.isPending}
            onClick={() => file.mutate()}
          >
            Antragsunterlagen herunterladen
          </PillButton>
          {file.isError && (
            <Note tone="error">{portalError(file.error, PACK_FAILED)}</Note>
          )}
        </>
      )}
      {r.downloadedAt && (
        <>
          <PortalField
            label="An welchem Tag haben Sie den Antrag an die Rentenversicherung versandt?"
            htmlFor={field}
          >
            <DateInput
              id={field}
              className={portalInputClass}
              value={date}
              onChange={setDate}
            />
          </PortalField>
          <PillButton
            size="md"
            variant="outline"
            className="self-start"
            disabled={!date || posted.isPending}
            onClick={() => posted.mutate()}
          >
            {posted.isPending ? 'Wird gespeichert …' : 'Versanddatum speichern'}
          </PillButton>
          {posted.isError && (
            <Note tone="error">{portalError(posted.error, SAVE_FAILED)}</Note>
          )}
        </>
      )}
    </PortalCard>
  );
}
