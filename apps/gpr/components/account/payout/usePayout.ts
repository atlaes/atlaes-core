'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import { httpStatus } from '@/lib/account-api';
import payoutApi, {
  type PayoutProblem,
  type PayoutState,
} from '@/lib/payout-api';

export const payoutKeys = {
  all: ['payout'] as const,
  state: () => [...payoutKeys.all, 'state'] as const,
  options: (id: string) => [...payoutKeys.all, 'options', id] as const,
  ze: (id: string) => [...payoutKeys.all, 'ze', id] as const,
};

export function usePayoutStateQuery(enabled = true) {
  return useQuery({
    queryKey: payoutKeys.state(),
    queryFn: () => payoutApi.getState(),
    enabled,
    retry: (count, error) => {
      const s = httpStatus(error);
      if (s === 401 || s === 404) return false;
      return count < 2;
    },
  });
}

export type PayoutView =
  | { state: 'loading' }
  | { state: 'empty' }
  | { state: 'error'; error: unknown; retry: () => void }
  | { state: 'ready'; data: PayoutState };

/** Auth gate + payout state for every `/account/payout` screen. */
export function usePayoutView(redirectTo: string): PayoutView {
  const { user, isLoading } = useAuth();
  const router = useRouter();
  const query = usePayoutStateQuery(!isLoading && !!user);
  useEffect(() => {
    if (!isLoading && !user) {
      router.push('/auth?redirect=' + encodeURIComponent(redirectTo));
    }
  }, [isLoading, user, router, redirectTo]);
  if (isLoading || !user || query.isPending) return { state: 'loading' };
  if (query.isError) {
    if (httpStatus(query.error) === 404) return { state: 'empty' };
    return {
      state: 'error',
      error: query.error,
      retry: () => {
        void query.refetch();
      },
    };
  }
  return { state: 'ready', data: query.data };
}

/**
 * Payout steps 2–4: a client who has not reviewed the decision yet (saved
 * link) is taken to the review first, unless the payout is already open.
 * While staff check the figures, only screen 2 with its notice is shown.
 */
export function useReleaseView(redirectTo: string): PayoutView {
  const router = useRouter();
  const view = usePayoutView(redirectTo);
  const tasks = view.state === 'ready' ? view.data.tasks : [];
  const review = tasks.some((t) => t.kind === 'release_refund')
    ? null
    : (tasks.find((t) => t.kind === 'review_decision')?.href ?? null);
  const release = view.state === 'ready' ? view.data.release : null;
  const held =
    !!release && !release.breakdown && redirectTo !== '/account/payout/release'
      ? '/account/payout/release'
      : null;
  const target = release?.status === 'open' ? (review ?? held) : null;
  useEffect(() => {
    if (target) router.replace(target);
  }, [target, router]);
  return target ? { state: 'loading' } : view;
}

/** Screen 3 / 3a: destination, methods and the current estimate. */
export function usePayoutOptions(release: PayoutState['release']) {
  return useQuery({
    queryKey: payoutKeys.options(release?.id ?? ''),
    queryFn: () => payoutApi.options(release!.id),
    enabled: release?.status === 'open',
  });
}

export function useInvalidatePayout() {
  const qc = useQueryClient();
  return () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: payoutKeys.all }),
      qc.invalidateQueries({ queryKey: ['account'] }),
    ]);
}

export function useConfirmDecision() {
  const invalidate = useInvalidatePayout();
  return useMutation({
    mutationFn: (decisionId: string) => payoutApi.confirmDecision(decisionId),
    onSuccess: () => invalidate(),
  });
}

export function useSubmitReport() {
  const invalidate = useInvalidatePayout();
  return useMutation({
    mutationFn: (v: {
      decisionId: string;
      description: string;
      noEvidence: boolean;
    }) =>
      payoutApi.submitReport(v.decisionId, {
        description: v.description,
        noEvidence: v.noEvidence,
      }),
    onSuccess: () => invalidate(),
  });
}

export function useAddReportDocuments() {
  const invalidate = useInvalidatePayout();
  return useMutation({
    mutationFn: (v: { reportId: string; files: File[] }) =>
      payoutApi.addReportDocuments(v.reportId, v.files),
    onSuccess: () => invalidate(),
  });
}

export function useUploadDecision() {
  const invalidate = useInvalidatePayout();
  return useMutation({
    mutationFn: (files: File[]) => payoutApi.uploadDecision(files),
    onSuccess: () => invalidate(),
  });
}

export function useDecisionNotReceived() {
  const invalidate = useInvalidatePayout();
  return useMutation({
    mutationFn: () => payoutApi.decisionNotReceived(),
    onSuccess: () => invalidate(),
  });
}

export function useConfirmReceipt() {
  const invalidate = useInvalidatePayout();
  return useMutation({
    mutationFn: (v: {
      releaseId: string;
      status: 'confirmed' | 'not_received';
      problem?: PayoutProblem;
      note?: string;
    }) =>
      payoutApi.confirmReceipt(v.releaseId, v.status, {
        problem: v.problem,
        note: v.note,
      }),
    onSuccess: () => invalidate(),
  });
}
