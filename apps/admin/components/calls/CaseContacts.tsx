'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import {
  addCaseContact,
  callCaseKey,
  type CaseContacts as Contacts,
  type ContactFields,
} from '@/lib/office-calls-api';
import {
  Button,
  ErrorText,
  Pill,
  formatDate,
  inputClass,
} from '@/components/ui';

const SOURCE = {
  call: 'from a call',
  letter: 'from a letter',
  manual: 'entered',
};

export const contactText = (c: ContactFields) =>
  [c.name, c.directLine, c.extension && `ext. ${c.extension}`]
    .filter(Boolean)
    .join(' · ');

/** Who handles this case at the office; earlier contacts stay listed. */
export function CaseContacts({
  claimId,
  contacts,
}: {
  claimId: string;
  contacts: Contacts;
}) {
  // The caller enters a contact with the result of the call.
  const mayAdd = useCan()('cases.work');
  const queryClient = useQueryClient();
  const none = { name: '', directLine: '', extension: '' };
  const [form, setForm] = useState<typeof none | null>(null);
  const add = useMutation({
    mutationFn: (input: Parameters<typeof addCaseContact>[1]) =>
      addCaseContact(claimId, input),
    onSuccess: () => {
      setForm(null);
      queryClient.invalidateQueries({ queryKey: callCaseKey(claimId) });
    },
  });
  const { current, history, suggestions } = contacts;
  return (
    <div className="space-y-2 text-sm text-gray-700">
      {current ? (
        <p>
          <span className="font-medium text-gray-900">
            {contactText(current)}
          </span>{' '}
          <span className="text-xs text-gray-500">
            {formatDate(current.eventDate)}, {SOURCE[current.source]}
          </span>
          {contacts.otherOffice && (
            <span className="ml-2">
              <Pill tone="wait">From before the case moved</Pill>
            </span>
          )}
        </p>
      ) : (
        <p className="text-gray-500">No named person yet.</p>
      )}
      {suggestions.map((s) => (
        <p key={s.letterId} className="flex flex-wrap items-center gap-2">
          <span>
            In the letter of {formatDate(s.letterDate)}: {contactText(s)}
          </span>
          {mayAdd ? (
            <Button
              size="sm"
              disabled={add.isPending}
              onClick={() =>
                add.mutate({
                  name: s.name,
                  directLine: s.directLine,
                  extension: s.extension,
                  letterId: s.letterId,
                })
              }
            >
              Confirm
            </Button>
          ) : (
            <Pill tone="wait">Not confirmed</Pill>
          )}
        </p>
      ))}
      {history.length > 1 && (
        <details>
          <summary className="cursor-pointer text-xs text-gray-500">
            Earlier contacts ({history.length - 1})
          </summary>
          <ul className="mt-1 space-y-1 text-xs">
            {history.slice(1).map((c) => (
              <li key={c.id}>
                {formatDate(c.eventDate)}: {contactText(c)}
                {c.office ? ` (${c.office})` : ''}
              </li>
            ))}
          </ul>
        </details>
      )}
      {mayAdd &&
        (form ? (
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              add.mutate(form);
            }}
          >
            {(
              [
                ['name', 'Name'],
                ['directLine', 'Direct line'],
                ['extension', 'Extension'],
              ] as const
            ).map(([key, label]) => (
              <input
                key={key}
                aria-label={label}
                placeholder={label}
                className={`${inputClass} max-w-[11rem]`}
                value={form[key]}
                onChange={(e) => setForm({ ...form, [key]: e.target.value })}
              />
            ))}
            <Button size="sm" type="submit" disabled={add.isPending}>
              Save contact
            </Button>
            <Button
              size="sm"
              variant="ghost"
              type="button"
              onClick={() => setForm(null)}
            >
              Cancel
            </Button>
          </form>
        ) : (
          <Button size="sm" onClick={() => setForm(none)}>
            Add a contact
          </Button>
        ))}
      {add.isError && <ErrorText error={add.error} fallback="Could not save" />}
    </div>
  );
}
