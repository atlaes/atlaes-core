'use client';

import { useState } from 'react';
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  FRIENDS_KEY,
  getIntroductions,
  recordIntroduction,
  withdrawIntroduction,
  type Introduction,
} from '@/lib/friend-referrals-api';
import { IntroductionLine } from '@/components/FriendReferralCard';
import {
  Button,
  EmptyState,
  ErrorText,
  Field,
  Pagination,
  Spinner,
  inputClass,
} from '@/components/ui';

const EMPTY = {
  referrerEmail: '',
  friendEmail: '',
  introducedOn: '',
  note: '',
};

/** Who introduced whom, with corrections. Every change is in the audit log. */
export function FriendIntroductions() {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const list = useQuery({
    queryKey: [...FRIENDS_KEY, 'introductions', search, page],
    queryFn: () => getIntroductions(search, page),
    placeholderData: keepPreviousData,
  });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-72">
          <Field label="Search" hint="E-mail address or code">
            <input
              className={inputClass}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </Field>
        </div>
        {!adding && (
          <Button onClick={() => setAdding(true)}>Add an introduction</Button>
        )}
      </div>
      {adding && <AddForm onClose={() => setAdding(false)} />}
      {!list.data ? (
        list.isError ? (
          <ErrorText
            error={list.error}
            fallback="Could not load the introductions"
          />
        ) : (
          <Spinner full />
        )
      ) : !list.data.introductions.length ? (
        <EmptyState title="No introductions" />
      ) : (
        <>
          {list.data.introductions.map((i) => (
            <Row key={i.id} i={i} />
          ))}
          <Pagination
            page={list.data.page}
            limit={list.data.limit}
            total={list.data.total}
            onPage={setPage}
          />
        </>
      )}
    </div>
  );
}

function AddForm({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState(EMPTY);
  const save = useMutation({
    mutationFn: () => recordIntroduction(form),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: FRIENDS_KEY });
      onClose();
    },
  });
  const set = (key: keyof typeof EMPTY) => ({
    className: inputClass,
    value: form[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setForm({ ...form, [key]: e.target.value }),
  });
  return (
    <form
      className="max-w-md space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <Field label="E-mail of the client who referred">
        <input type="email" required {...set('referrerEmail')} />
      </Field>
      <Field label="E-mail of the friend">
        <input type="email" required {...set('friendEmail')} />
      </Field>
      <Field label="Day of the introduction">
        <input type="date" required {...set('introducedOn')} />
      </Field>
      <Field label="What it is based on">
        <textarea rows={3} required minLength={3} {...set('note')} />
      </Field>
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending}>
          Save
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </form>
  );
}

function Row({ i }: { i: Introduction }) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState<string | null>(null);
  const withdraw = useMutation({
    mutationFn: (text: string) => withdrawIntroduction(i.id, text),
    onSuccess: () => {
      setReason(null);
      queryClient.invalidateQueries({ queryKey: FRIENDS_KEY });
    },
  });
  return (
    <div className="space-y-2 border-t border-gray-200 py-3">
      <p className="text-sm font-medium text-gray-900">
        {i.friend?.name ? `${i.friend.name}, ` : ''}
        {i.friendEmail}
        {!i.friend && ' (no account yet)'}
      </p>
      <IntroductionLine i={i} />
      {i.voided ? null : reason === null ? (
        <Button size="sm" variant="danger" onClick={() => setReason('')}>
          Withdraw
        </Button>
      ) : (
        <div className="max-w-md space-y-2">
          <Field label="Reason">
            <textarea
              rows={2}
              className={inputClass}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="danger"
              disabled={reason.trim().length < 3 || withdraw.isPending}
              onClick={() => withdraw.mutate(reason.trim())}
            >
              Withdraw
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setReason(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {withdraw.isError && (
        <ErrorText error={withdraw.error} fallback="Could not save" />
      )}
    </div>
  );
}
