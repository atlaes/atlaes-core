'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getOtherRefunds } from '@/lib/other-refunds-api';

const KEY = 'account-other-refunds';

export const useOtherRefunds = (claimId: string) =>
  useQuery({
    queryKey: [KEY, claimId],
    queryFn: () => getOtherRefunds(claimId),
    enabled: !!claimId,
  });

/** Runs one request and reads the section again. */
export function useOtherRefundsAction(onDone?: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (work: () => Promise<void>) => work(),
    onSuccess: async () => {
      onDone?.();
      await queryClient.invalidateQueries({ queryKey: [KEY] });
    },
  });
}
