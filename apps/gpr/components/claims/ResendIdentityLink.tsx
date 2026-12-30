'use client';

import { useMutation } from '@tanstack/react-query';
import claimsApi from '@/lib/claims-api';
import { apiErrorMessage } from '@/lib/api';
import ErrorNotice from './ErrorNotice';
import { RESEND_COPY } from './identity-window-copy';

/** Below the identity step: the link to it by e-mail, limited by the server. */
export default function ResendIdentityLink({ claimId }: { claimId: string }) {
  const resend = useMutation({
    mutationFn: () => claimsApi.resendIdentityLink(claimId),
  });
  return (
    <div className="claims-info-box claims-resend">
      <p>{RESEND_COPY.text}</p>
      <button
        type="button"
        className="claims-btn claims-btn-secondary"
        onClick={() => resend.mutate()}
        disabled={resend.isPending || resend.isSuccess}
      >
        {resend.isPending ? RESEND_COPY.sending : RESEND_COPY.button}
      </button>
      {resend.isSuccess && <p role="status">{RESEND_COPY.sent(resend.data)}</p>}
      <ErrorNotice
        message={
          resend.isError
            ? apiErrorMessage(resend.error, RESEND_COPY.failed)
            : null
        }
      />
    </div>
  );
}
