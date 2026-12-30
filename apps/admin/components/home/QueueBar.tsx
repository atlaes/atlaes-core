'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import { getQueue, getStaffTask } from '@/lib/staff-home-api';
import {
  homeHref,
  nextTask,
  parseContext,
  taskHref,
  visibleQueue,
} from '@/lib/staff-home-rules';
import { changeTask } from '@/lib/staff-tasks-api';
import { Button, ErrorText, inputClass } from '@/components/ui';

/** Time to read the result, or to stay, before the next task opens. */
const NEXT_AFTER_SECONDS = 5;

/**
 * "Save and next": shown on the page a task on Home led to. The work is
 * done with the page's own buttons. When that closed the task, the next one
 * of the same list opens; a save that failed leaves the task open and the
 * page as it is. A task a person created is closed here, with its result.
 */
export function QueueBar() {
  const params = useSearchParams();
  const pathname = usePathname();
  const taskId = params.get('task');
  const from = params.get('from');
  if (!taskId || from === null || pathname.startsWith('/home')) return null;
  return <Bar key={taskId} taskId={taskId} from={from} />;
}

function Bar({ taskId, from }: { taskId: string; from: string }) {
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

  const goOn = async () => {
    // What others finished in the meantime is skipped.
    const { data } = await queue.refetch();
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
        outcome: 'done',
      }),
    onSuccess: goOn,
  });

  const done = wasOpen && !!task.data && !isOpen;
  useEffect(() => {
    if (isOpen) setWasOpen(true);
  }, [isOpen]);
  useEffect(() => {
    if (!done) return;
    setSeconds(NEXT_AFTER_SECONDS);
    queryClient.invalidateQueries({ queryKey: ['staff-home'] });
  }, [done, queryClient]);
  const goOnRef = useRef(goOn);
  goOnRef.current = goOn;
  useEffect(() => {
    if (seconds === null || close.isPending || close.isSuccess) return;
    if (seconds === 0) {
      void goOnRef.current();
      return;
    }
    const timer = setTimeout(() => setSeconds(seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [seconds, close.isPending, close.isSuccess]);

  return (
    <div className="sticky top-0 z-20 -mx-4 -mt-6 mb-5 space-y-2 border-b border-gray-200 bg-white px-4 py-2.5 sm:-mx-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 text-sm text-gray-900" role="status">
          {task.isError ? (
            <ErrorText error={task.error} fallback="Could not load the task" />
          ) : !task.data ? (
            'Loading the task…'
          ) : isOpen ? (
            <>
              <span className="font-medium">{task.data.title}</span>
              {!task.data.allowed.close && caseStaff && (
                <span className="block text-xs text-gray-500">
                  The next task opens when this one is done on this page.
                </span>
              )}
            </>
          ) : done ? (
            <>
              <span className="font-medium">Done: {task.data.title}.</span>{' '}
              {seconds !== null &&
                (next
                  ? `The next task opens in ${seconds} seconds.`
                  : `This was the last one. Back to the list in ${seconds} seconds.`)}
            </>
          ) : (
            `This task is already closed: ${task.data.title}`
          )}
        </p>
        <span className="flex flex-wrap items-center gap-2">
          {done && seconds !== null && (
            <Button size="sm" variant="ghost" onClick={() => setSeconds(null)}>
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
            aria-label="Result of this task"
            placeholder="Result of this task"
            required
            maxLength={2000}
            className={`${inputClass} max-w-md`}
            value={result}
            onChange={(e) => setResult(e.target.value)}
          />
          <Button
            size="sm"
            variant="primary"
            type="submit"
            disabled={!result.trim() || close.isPending}
          >
            {close.isPending ? 'Saving…' : 'Save and next'}
          </Button>
          {close.isError && (
            <ErrorText error={close.error} fallback="Could not save" />
          )}
        </form>
      )}
    </div>
  );
}
