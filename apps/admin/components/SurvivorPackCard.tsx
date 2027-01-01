'use client';

import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getSurvivorAnswers,
  saveSurvivorAnswers,
  type SurvivorPackState,
} from '@/lib/survivor-pack-api';
import { fromYesNo, toYesNo, type YesNo } from '@/lib/survivor-pack-rules';
import { Button, ErrorText, Field, inputClass } from '@/components/ui';

/**
 * Surviving spouse: the two answers of the V0901 nobody asked the client.
 * Renders nothing while the pack of the claim is prepared by hand.
 */
export function SurvivorPackCard({
  claimId,
  wrap,
  onChanged,
}: {
  claimId: string;
  wrap: (body: ReactNode) => ReactNode;
  onChanged: () => void;
}) {
  const key = ['admin-claim-survivor-pack', claimId];
  const queryClient = useQueryClient();
  const q = useQuery({
    queryKey: key,
    queryFn: () => getSurvivorAnswers(claimId),
  });
  if (q.isLoading) return null;
  if (q.isError)
    return wrap(
      <ErrorText error={q.error} fallback="Could not load the answers" />
    );
  if (!q.data?.applicable) return null;
  return wrap(
    <Form
      claimId={claimId}
      state={q.data}
      onSaved={(state) => {
        queryClient.setQueryData(key, state);
        onChanged();
      }}
    />
  );
}

function Form({
  claimId,
  state,
  onSaved,
}: {
  claimId: string;
  state: SurvivorPackState;
  onSaved: (state: SurvivorPackState) => void;
}) {
  const [maritalStatus, setMaritalStatus] = useState(state.maritalStatus ?? '');
  const [others, setOthers] = useState<YesNo>(toYesNo(state.otherSurvivors));
  const save = useMutation({
    mutationFn: () =>
      saveSurvivorAnswers(claimId, {
        maritalStatus: maritalStatus.trim() || null,
        otherSurvivors: fromYesNo(others),
      }),
    onSuccess: onSaved,
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <p className="mb-3 text-xs text-gray-500">
        Ask the client before you answer. An empty answer leaves the field on
        the form empty, and the pack preview says so.
      </p>
      {state.frozenReason && (
        <p className="mb-3 text-xs text-gray-500">
          {state.frozenReason} These answers can no longer change.
        </p>
      )}
      <fieldset
        disabled={!!state.frozenReason || save.isPending}
        className="grid gap-3 sm:grid-cols-2"
      >
        <Field
          label="Marital status today (section 3, in German)"
          hint="Printed on the form as you type it."
        >
          <input
            className={inputClass}
            maxLength={40}
            value={maritalStatus}
            onChange={(e) => setMaritalStatus(e.target.value)}
          />
        </Field>
        <Field
          label="Other survivors (section 3.1)"
          hint="Yes: the box is ticked; write their names in by hand."
        >
          <select
            className={inputClass}
            value={others}
            onChange={(e) => setOthers(e.target.value as YesNo)}
          >
            <option value="">Not answered</option>
            <option value="no">No</option>
            <option value="yes">Yes</option>
          </select>
        </Field>
      </fieldset>
      {!state.frozenReason && (
        <div className="mt-3 flex items-center gap-3">
          <Button type="submit" variant="primary" disabled={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save answers'}
          </Button>
          {save.isSuccess && (
            <span className="text-xs text-emerald-700">Saved</span>
          )}
        </div>
      )}
      {save.isError && (
        <div className="mt-2">
          <ErrorText error={save.error} fallback="Could not save" />
        </div>
      )}
    </form>
  );
}
