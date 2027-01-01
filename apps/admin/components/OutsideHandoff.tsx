'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  acknowledgeOutside,
  handOver,
  isRecordedByHand,
  outsidePath,
  reverseOutside,
  type OutsideHandoff,
} from '@/lib/letters-api';
import { outsideInput, type OutsideForm } from '@/lib/letter-queue-rules';
import { ManagerOnly } from '@/components/ManagerOnly';
import {
  Button,
  ErrorText,
  Field,
  formatDate,
  inputClass,
} from '@/components/ui';

const EMPTY: OutsideForm = {
  externalReference: '',
  responsiblePerson: '',
  deadline: '',
  noDeadline: false,
  noDeadlineReason: '',
  handoffNote: '',
};

interface Item {
  item: 'letter' | 'payment';
  id: string;
  onChanged: () => void;
}

/** "Handled outside platform": for a case that is not on the platform. */
export function OutsideForm({
  item,
  id,
  onChanged,
  possibleDuplicate = false,
}: Item & {
  /** A payment that may be one we have: evidence is needed. */
  possibleDuplicate?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [recordedReason, setRecordedReason] = useState('');
  const [evidence, setEvidence] = useState('');
  const input =
    possibleDuplicate && evidence.trim().length < 3 ? null : outsideInput(form);
  const save = useMutation({
    mutationFn: (recordedReason?: string) =>
      handOver(outsidePath(item, id), {
        ...input!,
        recordedReason,
        ...(possibleDuplicate ? { duplicateEvidence: evidence.trim() } : {}),
      }),
    onSuccess: onChanged,
  });
  const field = (
    key: Exclude<keyof OutsideForm, 'noDeadline'>,
    label: string,
    placeholder?: string
  ) => (
    <Field label={label} htmlFor={`outside-${key}-${id}`}>
      <input
        id={`outside-${key}-${id}`}
        type={key === 'deadline' ? 'date' : 'text'}
        value={form[key]}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        placeholder={placeholder}
        className={inputClass}
      />
    </Field>
  );
  return (
    <section className="space-y-3 border-t border-gray-100 pt-3">
      {!open ? (
        <Button size="sm" onClick={() => setOpen(true)}>
          Handled outside platform
        </Button>
      ) : (
        <>
          <p className="text-sm text-gray-600">
            For a case that is only on the manual overview. Check it there
            first. This records who takes over; nothing is created, booked or
            sent. It stays open until you record the acknowledgement.
          </p>
          {field('externalReference', 'Reference outside the platform')}
          {field('responsiblePerson', 'Responsible person')}
          {form.noDeadline
            ? field('noDeadlineReason', 'Why is there no deadline?')
            : field('deadline', 'Deadline, also one that has passed')}
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input
              type="checkbox"
              checked={form.noDeadline}
              onChange={(e) =>
                setForm({ ...form, noDeadline: e.target.checked })
              }
            />
            There is no deadline
          </label>
          {field(
            'handoffNote',
            'What was handed over, and how',
            'e.g. scan sent by e-mail'
          )}
          {possibleDuplicate && (
            <Field
              label="What shows that this is a payment of its own?"
              htmlFor={`outside-evidence-${id}`}
            >
              <input
                id={`outside-evidence-${id}`}
                value={evidence}
                onChange={(e) => setEvidence(e.target.value)}
                placeholder="e.g. two credits on the bank statement"
                className={inputClass}
              />
            </Field>
          )}
          <div className="flex gap-2">
            <Button
              variant="primary"
              disabled={!input || save.isPending}
              onClick={() => save.mutate(undefined)}
            >
              Save as handled outside
            </Button>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
          {save.isError && (
            <ErrorText error={save.error} fallback="Could not save" />
          )}
          {isRecordedByHand(save.error) && (
            <ManagerOnly capability="money.reassign">
              <div className="space-y-2">
                <Field
                  label="Why is this another payment?"
                  htmlFor={`recorded-${id}`}
                >
                  <input
                    id={`recorded-${id}`}
                    value={recordedReason}
                    onChange={(e) => setRecordedReason(e.target.value)}
                    className={inputClass}
                  />
                </Field>
                <Button
                  size="sm"
                  variant="danger"
                  disabled={
                    !input || recordedReason.trim().length < 3 || save.isPending
                  }
                  onClick={() => save.mutate(recordedReason.trim())}
                >
                  I checked: handled outside
                </Button>
              </div>
            </ManagerOnly>
          )}
        </>
      )}
    </section>
  );
}

/** The record, with the acknowledgement and the way back. */
export function OutsideStatus({
  item,
  id,
  onChanged,
  outside: o,
  mayTakeBack,
}: Item & { outside: OutsideHandoff; mayTakeBack: boolean }) {
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [back, setBack] = useState(false);
  const path = outsidePath(item, id);
  const acknowledge = useMutation({
    mutationFn: () => acknowledgeOutside(path, note.trim()),
    onSuccess: onChanged,
  });
  const reverse = useMutation({
    mutationFn: () => reverseOutside(path, reason.trim()),
    onSuccess: onChanged,
  });
  return (
    <section className="space-y-3">
      <h3 className="text-xs font-medium uppercase tracking-wide text-gray-500">
        Handled outside platform
      </h3>
      <dl className="grid grid-cols-[130px_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="text-gray-500">Reference</dt>
        <dd className="break-words">{o.externalReference}</dd>
        <dt className="text-gray-500">Responsible</dt>
        <dd className="break-words">{o.responsiblePerson}</dd>
        <dt className="text-gray-500">Deadline</dt>
        <dd className="break-words">
          {o.deadline ? formatDate(o.deadline) : `None: ${o.noDeadlineReason}`}
          {o.deadlineMissed && (
            <span className="ml-2 font-medium text-red-700">Missed</span>
          )}
        </dd>
        <dt className="text-gray-500">Handed over</dt>
        <dd className="break-words">
          {o.handoffNote}
          <span className="block text-xs text-gray-500">
            {formatDate(o.createdAt, true)}
            {o.createdBy ? ` by ${o.createdBy}` : ''}
          </span>
        </dd>
        <dt className="text-gray-500">Acknowledged</dt>
        <dd className="break-words">
          {o.acknowledgedAt ? (
            <>
              {o.acknowledgedNote}
              <span className="block text-xs text-gray-500">
                {formatDate(o.acknowledgedAt, true)}
                {o.acknowledgedBy ? ` by ${o.acknowledgedBy}` : ''}
              </span>
            </>
          ) : (
            <span className="text-amber-700">Not yet</span>
          )}
        </dd>
      </dl>
      {!o.acknowledgedAt && (
        <div className="space-y-2">
          <Field label="Who acknowledged it, and how" htmlFor={`ack-${id}`}>
            <input
              id={`ack-${id}`}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className={inputClass}
            />
          </Field>
          <Button
            size="sm"
            variant="primary"
            disabled={!note.trim() || acknowledge.isPending}
            onClick={() => acknowledge.mutate()}
          >
            Record acknowledgement
          </Button>
          {acknowledge.isError && (
            <ErrorText error={acknowledge.error} fallback="Could not save" />
          )}
        </div>
      )}
      {mayTakeBack && !back && (
        <Button size="sm" variant="ghost" onClick={() => setBack(true)}>
          Marked by mistake? Take it back
        </Button>
      )}
      {mayTakeBack && back && (
        <div className="space-y-2">
          <Field label="Why does it belong here?" htmlFor={`back-${id}`}>
            <input
              id={`back-${id}`}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className={inputClass}
            />
          </Field>
          <Button
            size="sm"
            variant="danger"
            disabled={!reason.trim() || reverse.isPending}
            onClick={() => reverse.mutate()}
          >
            Take it back into the platform
          </Button>
          {reverse.isError && (
            <ErrorText error={reverse.error} fallback="Could not save" />
          )}
        </div>
      )}
    </section>
  );
}
