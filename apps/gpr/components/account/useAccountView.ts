'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import { usePayoutClaim } from '@/lib/payout-claim';
import accountApi, {
  AccountCase,
  UploadLetterInput,
  httpStatus,
} from '@/lib/account-api';

export const accountKeys = {
  all: ['account'] as const,
  case: (claim: string | null = null, task: string | null = null) =>
    [...accountKeys.all, 'case', claim, task] as const,
};

export function useAccountCaseQuery(
  enabled: boolean,
  task: string | null = null
) {
  // Only an account with a payout customer's case has a choice.
  const claim = usePayoutClaim();
  return useQuery({
    queryKey: accountKeys.case(claim, task),
    queryFn: () => accountApi.getCase(claim, task),
    enabled,
    retry: (count, error) => {
      const status = httpStatus(error);
      if (status === 401 || status === 404) return false;
      return count < 2;
    },
  });
}

export type AccountView =
  | { state: 'loading' }
  | { state: 'unauthenticated' }
  | { state: 'empty' }
  | { state: 'error'; error: unknown; retry: () => void }
  | { state: 'ready'; data: AccountCase; refetch: () => void };

/**
 * Auth gate + case query for every `/account` screen. Redirects to `/auth`
 * like the dashboard when the session is gone; 404 (no case yet) becomes
 * the `empty` state.
 */
export function useAccountView(
  redirectTo = '/account',
  /** The screen of one request: its case, whichever was looked at. */
  task: string | null = null
): AccountView {
  const { user, isLoading: authLoading } = useAuth();
  const router = useRouter();
  const query = useAccountCaseQuery(!authLoading && !!user, task);

  useEffect(() => {
    if (!authLoading && !user) {
      router.push('/auth?redirect=' + encodeURIComponent(redirectTo));
    }
  }, [authLoading, user, router, redirectTo]);

  if (authLoading) return { state: 'loading' };
  if (!user) return { state: 'unauthenticated' };
  if (query.isLoading || query.isPending) return { state: 'loading' };
  if (query.isError) {
    const status = httpStatus(query.error);
    if (status === 401) return { state: 'unauthenticated' };
    if (status === 404) return { state: 'empty' };
    return {
      state: 'error',
      error: query.error,
      retry: () => {
        void query.refetch();
      },
    };
  }
  if (!query.data) return { state: 'empty' };
  return {
    state: 'ready',
    data: query.data,
    refetch: () => {
      void query.refetch();
    },
  };
}

export function useUploadLetterMutation() {
  const queryClient = useQueryClient();
  const claim = usePayoutClaim();
  return useMutation({
    mutationFn: (input: UploadLetterInput) =>
      accountApi.uploadLetter(input, claim),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: accountKeys.all });
    },
  });
}

/**
 * Answers a request: the written answer first, then the files. `onAnswered`
 * runs in between, so a retry after a failed upload does not send the
 * answer twice.
 */
export function useAnswerTaskMutation(taskId: string, onAnswered: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { files: File[]; answer: string }) => {
      const answer = input.answer.trim();
      if (answer) {
        await accountApi.answerTask(taskId, answer);
        onAnswered();
      }
      if (input.files.length)
        await accountApi.uploadTaskDocuments(taskId, input.files);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: accountKeys.all });
    },
  });
}

/** "I need help" and "I need more time". */
export function useTaskQuestionMutation(taskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { message: string } | { expectedDate: string }) =>
      'message' in input
        ? accountApi.askForHelp(taskId, input.message)
        : accountApi.askForMoreTime(taskId, input.expectedDate),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: accountKeys.all });
    },
  });
}
