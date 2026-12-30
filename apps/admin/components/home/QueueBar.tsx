'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import { getQueue, getStaffTask } from '@/lib/staff-home-api';
import {
  cardsAreStale,
  countdown,
  holdsText,
  homeHref,
  nextTask,
  parseContext,
  taskHref,
  visibleQueue,
  type BarTask,
} from '@/lib/staff-home-rules';
import { isCall } from '@/lib/staff-task-rules';
import { changeTask } from '@/lib/staff-tasks-api';
import { Button, ErrorText, inputClass } from '@/components/ui';

const BAR = '[data-queue-bar]';
const FIELD = 'input, textarea, select, [contenteditable="true"]';
/** Ticked or picked, not written. */
const NO_TEXT = ['checkbox', 'radio', 'button', 'submit', 'range', 'color'];

/** The field of the page an event came from; not one of the bar itself. */
function pageField(event: Event): HTMLElement | null {
  const field =
    event.target instanceof Element
      ? event.target.closest<HTMLElement>(FIELD)
      : null;
  return field && !field.closest(BAR) ? field : null;
}

function textOf(field: HTMLElement): string {
  if (field instanceof HTMLInputElement)
    return NO_TEXT.includes(field.type) ? '' : field.value;
  if (field instanceof HTMLTextAreaElement) return field.value;
  return field.isContentEditable ? (field.textContent ?? '') : '';
}

/** Whether text somebody typed is still in a field of the page. */
function useUnsavedText(): () => boolean {
  const typed = useRef(new Set<HTMLElement>());
  useEffect(() => {
    const note = (event: Event) => {
      const field = pageField(event);
      if (field) typed.current.add(field);
    };
    document.addEventListener('input', note, true);
    return () => document.removeEventListener('input', note, true);
  }, []);
  return useCallback(() => {
    typed.current.forEach((f) => {
      if (!f.isConnected) typed.current.delete(f);
    });
    return holdsText(
      Array.from(typed.current, (f) => ({
        isConnected: f.isConnected,
        text: textOf(f),
      }))
    );
  }, []);
}

/**
 * "Save and next": shown on the page a task on Home led to. The work is
 * done with the page's own buttons. When that closed the task, the next one
 * of the same list opens; a save that failed leaves the task open and the
 * page as it is, and unsaved text on the page keeps it open. A task a person
 * created is closed here, with its result; a call only by logging it below, or
 * here as not needed, with the reason.
 */
export function QueueBar() {
  const params = useSearchParams();
  const pathname = usePathname();
  const taskId = params.get('task');
  const from = params.get('from');
  // Above the bar: it goes on over the tasks of one page.
  const unsaved = useUnsavedText();
  const shown = useRef<BarTask | null>(null);
  if (!taskId || from === null || pathname.startsWith('/home')) return null;
  return (
    <Bar
      key={taskId}
      taskId={taskId}
      from={from}
      unsaved={unsaved}
      shown={shown}
    />
  );
}

function Bar({
  taskId,
  from,
  unsaved,
  shown,
}: {
  taskId: string;
  from: string;
  unsaved: () => boolean;
  /** What the bar showed last, also for the task before this one. */
  shown: React.MutableRefObject<BarTask | null>;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const caseStaff = useCan()('cases.work');
  const ctx = parseContext(new URLSearchParams(from));
  const taskKey = ['staff-tasks', 'one', taskId];
  const task = useQuery({
    queryKey: taskKey,
    queryFn: () => getStaffTask(taskId),
    staleTime: 0,
  });
  const queue = useQuery({
    queryKey: ['staff-home', 'queue', from],
    queryFn: () => getQueue(ctx),
  });
  const list = queue.data ? visibleQueue(queue.data.tasks, ctx) : [];
  // The order when this task was opened: its own place is known after it
  // has left the list.
  const order = useRef<string[] | null>(null);
  if (!order.current && queue.data && !queue.isFetching)
    order.current = list.map((t) => t.id);
  const next = nextTask(order.current ?? [], taskId, list);

  const isOpen = task.data?.status === 'open';
  const phone = !!task.data && isCall(task.data);
  const [wasOpen, setWasOpen] = useState(false);
  const [seconds, setSeconds] = useState<number | null>(null);
  const [result, setResult] = useState('');

  // Every successful action on the page may have been the one.
  useEffect(
    () =>
      queryClient.getMutationCache().subscribe((event) => {
        if (event.type === 'updated' && event.action.type === 'success')
          queryClient.invalidateQueries({
            queryKey: ['staff-tasks', 'one', taskId],
          });
      }),
    [queryClient, taskId]
  );

  // The Tasks and Internal reviews cards; forms on the page stay as they are.
  const open = task.data ? isOpen : null;
  useEffect(() => {
    const now = { id: taskId, open };
    const stale = cardsAreStale(shown.current, now);
    shown.current = now;
    if (!stale) return;
    queryClient.invalidateQueries({ queryKey: ['staff-tasks'] });
    queryClient.invalidateQueries({ queryKey: ['internal-reviews'] });
  }, [taskId, open, shown, queryClient]);

  // Read after waiting for the server: the person may have begun to write.
  const fieldUsed = useRef(false);
  const goOn = async (byItself = false) => {
    // What others finished in the meantime is skipped.
    const { data } = await queue.refetch();
    if (byItself && (fieldUsed.current || unsaved())) {
      setSeconds(null);
      return;
    }
    const target = nextTask(
      order.current ?? [],
      taskId,
      data ? visibleQueue(data.tasks, ctx) : list
    );
    const href = target && taskHref(target, ctx, caseStaff);
    router.push(href ?? homeHref(ctx));
  };
  const close = useMutation({
    mutationFn: () =>
      changeTask(taskId, {
        action: 'close',
        note: result.trim(),
        outcome: phone ? 'cancelled' : 'done',
      }),
    onSuccess: () => goOn(true),
  });

  const done = wasOpen && !!task.data && !isOpen;
  useEffect(() => {
    if (isOpen) setWasOpen(true);
  }, [isOpen]);
  useEffect(() => {
    if (!done) return;
    setSeconds(countdown('done', null, unsaved()));
    queryClient.invalidateQueries({ queryKey: ['staff-home'] });
  }, [done, queryClient, unsaved]);
  useEffect(() => {
    if (!done) return;
    const stop = (event: Event) => {
      if (!pageField(event)) return;
      fieldUsed.current = true;
      setSeconds((s) => countdown('field_used', s, false));
    };
    const events = ['input', 'keydown', 'focusin'];
    events.forEach((e) => document.addEventListener(e, stop, true));
    return () =>
      events.forEach((e) => document.removeEventListener(e, stop, true));
  }, [done]);
  const goOnRef = useRef(goOn);
  goOnRef.current = goOn;
  useEffect(() => {
    if (seconds === null || close.isPending || close.isSuccess) return;
    if (seconds === 0) {
      void goOnRef.current(true);
      return;
    }
    const timer = setTimeout(
      () => setSeconds(countdown('tick', seconds, unsaved())),
      1000
    );
    return () => clearTimeout(timer);
  }, [seconds, close.isPending, close.isSuccess, unsaved]);

  return (
    <div
      data-queue-bar
      className="sticky top-0 z-20 -mx-4 -mt-6 mb-5 space-y-2 border-b border-gray-200 bg-white px-4 py-2.5 sm:-mx-6 sm:px-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 text-sm text-gray-900" role="status">
          {task.isError ? (
            <ErrorText error={task.error} fallback="Could not load the task" />
          ) : !task.data ? (
            'Loading the task…'
          ) : isOpen ? (
            <>
              <span className="font-medium">{task.data.title}</span>
              {(phone || (!task.data.allowed.close && caseStaff)) && (
                <span className="block text-xs text-gray-500">
                  {phone
                    ? 'Log the result on this page: that closes the call.'
                    : 'The next task opens when this one is done on this page.'}
                </span>
              )}
            </>
          ) : done ? (
            <>
              <span className="font-medium">Done: {task.data.title}.</span>{' '}
              {seconds === null
                ? 'You stay on this page until you go on.'
                : next
                  ? `The next task opens in ${seconds} seconds.`
                  : `This was the last one. Back to the list in ${seconds} seconds.`}
            </>
          ) : (
            `This task is already closed: ${task.data.title}`
          )}
        </p>
        <span className="flex flex-wrap items-center gap-2">
          {done && seconds !== null && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setSeconds(countdown('stay', seconds, false))}
            >
              Stay here
            </Button>
          )}
          <Button
            size="sm"
            variant={done ? 'primary' : 'secondary'}
            disabled={!queue.data || (isOpen && !next)}
            onClick={() => void goOn()}
          >
            {isOpen ? 'Skip to the next task' : 'Next task'}
          </Button>
          <Link
            href={homeHref(ctx, isOpen ? taskId : next?.id)}
            className="text-xs text-brand-dark hover:underline"
          >
            Back to the list
          </Link>
        </span>
      </div>
      {isOpen && task.data?.allowed.close && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            close.mutate();
          }}
        >
          <input
            aria-label={
              phone ? 'Why the call is not needed' : 'Result of this task'
            }
            placeholder={
              phone
                ? 'Only if the call is not needed: why'
                : 'Result of this task'
            }
            required
            maxLength={2000}
            className={`${inputClass} max-w-md`}
            value={result}
            onChange={(e) => setResult(e.target.value)}
          />
          <Button
            size="sm"
            variant={phone ? 'secondary' : 'primary'}
            type="submit"
            disabled={!result.trim() || close.isPending}
          >
            {close.isPending
              ? 'Saving…'
              : phone
                ? 'Not needed'
                : 'Save and next'}
          </Button>
          {close.isError && (
            <ErrorText error={close.error} fallback="Could not save" />
          )}
        </form>
      )}
    </div>
  );
}
