'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getClaimAttribution,
  getPartnerRegister,
  setClaimAttribution,
  type AttributionTouch,
  type PartnerDef,
} from '@/lib/partners-api';
import { ManagerOnly } from '@/components/ManagerOnly';
import { PartnerConflict } from '@/components/PartnerConflict';
import { PartnerHistory } from '@/components/PartnerHistory';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  formatDate,
  inputClass,
} from '@/components/ui';

/**
 * Claim page: which partner introduced this person (Johannes, 16 Dec 2026,
 * "GPR partner attribution" § 1). Shows the credit, how it was decided and
 * anything to review, the visits the site recorded, and lets staff record
 * a direct introduction (e.g. an All About Berlin e-mail) or correct the
 * credit. A change applies to the refund, that is the person's own GPR
 * claims; the automatic result is kept and the change is audited.
 */

const MATCHED_BY: Record<string, string> = {
  introduction: 'recorded introduction',
  entry_path: 'partner link',
  placement: 'widget placement',
  utm_source_medium: 'utm source + medium',
  utm_source: 'utm source',
  landing_page: 'partner page',
  referrer_domain: 'referring website',
  staff: 'staff',
};

const TERMS: Record<NonNullable<PartnerDef['terms']>, string> = {
  paid: 'paid',
  track: 'tracked only',
  manual: 'manual',
};

const partnerLabel = (p: PartnerDef) =>
  p.terms ? `${p.label} (${TERMS[p.terms]})` : p.label;

function touchLine(t: AttributionTouch): string {
  const where = t.entryPath
    ? `${t.entryPath} → ${t.landingPage ?? '/'}`
    : (t.landingPage ?? '');
  const source = [t.utmSource, t.utmMedium].filter(Boolean).join(' / ');
  const clicks = [
    t.gclid && 'gclid',
    t.gbraid && 'gbraid',
    t.wbraid && 'wbraid',
    t.msclkid && 'msclkid',
    t.fbclid && 'fbclid',
  ].filter(Boolean);
  return [
    where,
    source && `utm ${source}`,
    t.utmCampaign && `campaign ${t.utmCampaign}`,
    t.referrer && `from ${t.referrer}`,
    t.partner && `page ${t.partner}`,
    t.placement && `placement ${t.placement}`,
    clicks.length ? clicks.join(', ') : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

export function PartnerAttributionCard({
  claimId,
  wrap,
}: {
  claimId: string;
  wrap: (body: React.ReactNode, action?: React.ReactNode) => React.ReactNode;
}) {
  const queryClient = useQueryClient();
  const key = ['admin-claim-attribution', claimId];
  const view = useQuery({
    queryKey: key,
    queryFn: () => getClaimAttribution(claimId),
  });
  const register = useQuery({
    queryKey: ['admin-partner-register'],
    queryFn: getPartnerRegister,
    staleTime: 60 * 60 * 1000,
  });
  const [editing, setEditing] = useState(false);
  const [partner, setPartner] = useState('');
  const [placement, setPlacement] = useState('');
  const [introducedOn, setIntroducedOn] = useState('');
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState('');

  const save = useMutation({
    mutationFn: () =>
      setClaimAttribution(claimId, {
        partner: partner || null,
        placement: placement.trim() || null,
        reason: reason.trim(),
        evidence: evidence.trim() || null,
        introducedOn: introducedOn || null,
      }),
    onSuccess: (next) => {
      queryClient.setQueryData(key, next);
      setEditing(false);
    },
  });

  const label = (id: string | null | undefined) => {
    if (!id) return null;
    const def = register.data?.find((p) => p.id === id);
    return def ? partnerLabel(def) : id;
  };

  const open = () => {
    setPartner(view.data?.partner ?? '');
    setPlacement(view.data?.placement ?? '');
    setIntroducedOn('');
    setReason('');
    setEvidence('');
    setEditing(true);
  };

  if (view.isLoading) return wrap(<Spinner />);
  if (view.isError || !view.data) {
    return wrap(
      <ErrorText error={view.error} fallback="Could not load the attribution" />
    );
  }

  const a = view.data;
  const auto =
    a.claimAttribution?.resolution ?? a.accountAttribution?.resolution;
  const touches =
    a.claimAttribution?.touches ?? a.accountAttribution?.touches ?? [];
  const staff = (a.accountAttribution?.staff ?? []).filter(
    (s) => !s.claimIds || s.claimIds.includes(claimId)
  );
  const intro = a.introduction;
  const review = auto?.review ?? [];

  const body = (
    <div className="space-y-3 text-sm">
      <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-1">
        <dt className="text-gray-500">Partner</dt>
        <dd className="text-gray-900">
          {label(a.partner) ?? <span className="text-gray-400">none</span>}
        </dd>
        <dt className="text-gray-500">Placement</dt>
        <dd className="text-gray-900">{a.placement ?? '—'}</dd>
        <dt className="text-gray-500">Introduced on</dt>
        <dd className="text-gray-900">
          {intro.introducedAt ? formatDate(intro.introducedAt) : '—'}
        </dd>
        <dt className="text-gray-500">Decided by</dt>
        <dd className="text-gray-900">
          {intro.origin === 'staff' && staff.length
            ? `staff, ${formatDate(staff[staff.length - 1].at, true)}`
            : intro.origin === 'introduction' || intro.origin === 'import'
              ? `${intro.origin === 'import' ? 'row of the old sheets' : 'recorded introduction'}${
                  intro.reference ? ` ${intro.reference}` : ''
                }`
              : auto?.matchedBy
                ? `${MATCHED_BY[auto.matchedBy] ?? auto.matchedBy}${
                    auto.touchIndex !== null && touches.length > 1
                      ? ` (visit ${auto.touchIndex + 1} of ${touches.length})`
                      : ''
                  }`
                : '—'}
          {auto?.excluded && (
            <span className="ml-2 text-amber-700">
              excluded ({auto.excluded} traffic)
            </span>
          )}
        </dd>
      </dl>

      {intro.partner && intro.matchedBy === 'referrer_domain' && (
        <p className="text-amber-700">
          Only the website the visitor came from is known, so this earns no
          commission. Record an introduction if there is proof of one.
        </p>
      )}

      {review.length > 0 && (
        <ul className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
          {review.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}

      {touches.length > 0 && (
        <details>
          <summary className="cursor-pointer text-gray-600">
            Visits recorded ({touches.length})
          </summary>
          <ol className="mt-1 space-y-0.5 text-xs text-gray-600">
            {touches.map((t, i) => (
              <li key={i}>
                {t.at ? formatDate(t.at, true) : '—'} · {touchLine(t) || '—'}
              </li>
            ))}
          </ol>
        </details>
      )}

      {staff.length > 0 && (
        <details>
          <summary className="cursor-pointer text-gray-600">
            Staff changes ({staff.length})
          </summary>
          <ol className="mt-1 space-y-1 text-xs text-gray-600">
            {staff.map((s, i) => (
              <li key={i}>
                {formatDate(s.at, true)}: {label(s.previous.partner) ?? 'none'}{' '}
                → {label(s.partner) ?? 'none'}
                {s.introducedOn
                  ? `, introduced ${formatDate(s.introducedOn)}`
                  : ''}
                . {s.reason}
                {s.evidence ? ` (${s.evidence})` : ''}
              </li>
            ))}
          </ol>
        </details>
      )}

      <PartnerHistory attribution={a} label={(id) => label(id)} />

      <PartnerConflict
        claimId={claimId}
        partner={a.partner}
        friend={a.friend}
        conflicts={a.conflicts}
      />

      {editing && (
        <div className="space-y-3 rounded-md border border-gray-200 bg-white p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Partner" htmlFor="attr-partner">
              <select
                id="attr-partner"
                value={partner}
                onChange={(e) => setPartner(e.target.value)}
                className={inputClass}
              >
                <option value="">No partner</option>
                {(register.data ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {partnerLabel(p)}
                  </option>
                ))}
              </select>
            </Field>
            <Field
              label="Placement"
              htmlFor="attr-placement"
              hint="e.g. aab-email, berlinexpats"
            >
              <input
                id="attr-placement"
                value={placement}
                maxLength={100}
                onChange={(e) => setPlacement(e.target.value)}
                className={inputClass}
              />
            </Field>
            <Field label="Introduced on" htmlFor="attr-date">
              <input
                id="attr-date"
                type="date"
                value={introducedOn}
                onChange={(e) => setIntroducedOn(e.target.value)}
                className={inputClass}
              />
            </Field>
            <Field
              label="Evidence"
              htmlFor="attr-evidence"
              hint="Reference, e.g. AAB-E-001 or the partner's case ID"
            >
              <input
                id="attr-evidence"
                value={evidence}
                maxLength={500}
                onChange={(e) => setEvidence(e.target.value)}
                className={inputClass}
              />
            </Field>
          </div>
          <Field label="Reason" htmlFor="attr-reason">
            <input
              id="attr-reason"
              value={reason}
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
              placeholder="E-mail introduction from All About Berlin"
              className={inputClass}
            />
          </Field>
          <p className="text-xs text-gray-500">
            Applies to this refund: this claim and the person&apos;s other own
            GPR claims. A widow&apos;s or widower&apos;s claim and other
            services keep their own introduction. The automatic result is kept
            and the change is logged.
          </p>
          <div className="flex gap-2">
            <Button
              variant="primary"
              size="sm"
              disabled={reason.trim().length < 3 || save.isPending}
              onClick={() => save.mutate()}
            >
              Save
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
          {save.isError && (
            <ErrorText error={save.error} fallback="Could not save" />
          )}
        </div>
      )}
    </div>
  );

  return wrap(
    body,
    !editing && (
      <ManagerOnly
        capability="partners.manage"
        text="Only a manager can change this."
      >
        <Button size="sm" onClick={open}>
          Record introduction
        </Button>
      </ManagerOnly>
    )
  );
}
