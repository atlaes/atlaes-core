'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type OpsSetting,
  type PayoutReviewsSetting,
} from '@/lib/ops-settings-api';
import { PRODUCT_LABEL, type PayoutProduct } from '@/lib/payout-timer-rules';
import { ReviewInvitationSettings } from '@/components/ReviewInvitationSettings';
import { SettingChanged } from '@/components/settings/SettingChanged';
import { Button, ErrorText, Field, Spinner, inputClass } from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];

/** Settings → where clients are asked for a public review, per service. */
function ReviewLinksCard({ product }: { product: PayoutProduct }) {
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const links = settings.data?.find((s) => s.key === 'payout_reviews');
  const invitation = settings.data?.find((s) => s.key === 'review_invitation');
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Public reviews ({PRODUCT_LABEL[product]})
      </h2>
      <p className="mt-0.5 text-xs text-gray-500">
        {product === 'gpr'
          ? 'A client who confirms that the money arrived is asked for a review, once. From the start date of the review invitation on, that invitation takes over; of the two values here only the Trustpilot address still counts then.'
          : 'The e-mail that checks whether the money arrived also asks for a review, once per client. Without links and without a Trustpilot address nobody is asked.'}
      </p>
      {settings.isLoading ? (
        <Spinner />
      ) : settings.isError || !links || !invitation ? (
        <div className="mt-3">
          <ErrorText
            error={settings.error}
            fallback="Could not load the settings"
          />
        </div>
      ) : (
        <div className="mt-4 divide-y divide-gray-100">
          <Links product={product} setting={links} />
          {product === 'gpr' && (
            <ReviewInvitationSettings
              key={invitation.updatedAt}
              setting={invitation}
            />
          )}
        </div>
      )}
    </section>
  );
}

const linesToLinks = (s: string) =>
  s
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const i = l.indexOf('|');
      return i < 0
        ? { label: l, url: '' }
        : { label: l.slice(0, i).trim(), url: l.slice(i + 1).trim() };
    });

function Links({
  product,
  setting,
}: {
  product: PayoutProduct;
  setting: OpsSetting;
}) {
  const queryClient = useQueryClient();
  const current = (setting.value as PayoutReviewsSetting)[product];
  const [draft, setDraft] = useState<{ links: string; bcc: string } | null>(
    null
  );
  const save = useMutation({
    mutationFn: () =>
      saveOpsSetting('payout_reviews', {
        [product]: {
          links: linesToLinks(draft!.links),
          trustpilotBcc: draft!.bcc.trim() || null,
        },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      setDraft(null);
    },
  });
  if (!draft)
    return (
      <div className="space-y-2 pb-4 last:pb-0">
        <p className="text-sm text-gray-800">
          Review links: {current.links.map((l) => l.label).join(', ') || 'none'}
        </p>
        <p className="text-sm text-gray-800">
          Trustpilot invitation address: {current.trustpilotBcc ?? 'none'}
        </p>
        <SettingChanged setting={setting} shared />
        <Button
          size="sm"
          onClick={() => {
            setDraft({
              links: current.links
                .map((l) => `${l.label} | ${l.url}`)
                .join('\n'),
              bcc: current.trustpilotBcc ?? '',
            });
            save.reset();
          }}
        >
          Change
        </Button>
      </div>
    );
  return (
    <form
      className="space-y-3 pb-4 last:pb-0"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <Field
        label="Review links"
        htmlFor={`${product}-links`}
        hint="One per line: Label | https://…"
      >
        <textarea
          id={`${product}-links`}
          rows={3}
          value={draft.links}
          onChange={(e) => setDraft({ ...draft, links: e.target.value })}
          className={inputClass}
        />
      </Field>
      <Field
        label="Trustpilot invitation address"
        htmlFor={`${product}-bcc`}
        hint="Gets a blind copy of the e-mail that asks for the review."
      >
        <input
          id={`${product}-bcc`}
          type="email"
          value={draft.bcc}
          onChange={(e) => setDraft({ ...draft, bcc: e.target.value })}
          className={inputClass}
        />
      </Field>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save'}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setDraft(null)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export const GprReviewLinksCard = () => <ReviewLinksCard product="gpr" />;
export const CompanyPensionReviewLinksCard = () => (
  <ReviewLinksCard product="bav" />
);
