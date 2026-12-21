'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { apiErrorMessage } from '@/lib/account-api';
import payoutApi, {
  type PayoutOptions,
  type PayoutRelease,
  type PayoutRoute,
  type PayoutState,
} from '@/lib/payout-api';
import { countryName } from './bank-validation';
import { BANK_COPY as T, METHOD_COPY, eur, money, tierText } from './copy';
import { PayoutFrame, Question, releaseTitle } from './PayoutFrame';
import { METHOD_PARAM, methodTitle } from './PayoutMethod';
import { ReleaseClosed } from './ReleaseClosed';
import {
  accountCountry,
  currencyName,
  prefillFor,
  releaseFields,
  validateReleaseBank,
  type Destination,
  type ReleaseBankErrors,
  type ReleaseBankInput,
  type ReleaseField,
} from './release-methods';
import { useInvalidatePayout, usePayoutOptions } from './usePayout';

const OPTIONS = '/account/payout/release/route';
const REFUND = '/account/payout/release';

function routeFrom(
  param: string | null | undefined,
  release: PayoutRelease
): PayoutRoute | null {
  const named = (['A', 'B', 'C'] as const).filter(
    (r) => METHOD_PARAM[r] === param
  )[0];
  return named ?? release.route ?? (release.sepaReady ? 'A' : null);
}

/** Screen 3a · Confirm bank details (spec v1.5; Figma G08–G10). */
export function BankDetails({ data }: { data: PayoutState }) {
  const router = useRouter();
  const params = useSearchParams();
  const release = data.release;
  const open = release?.status === 'open' ? release : null;
  const query = usePayoutOptions(release);
  const o = query.data;
  const route = open ? routeFrom(params?.get('method'), open) : null;
  const offered =
    !!o?.destination &&
    !!route &&
    o.methods.some((m) => m.route === route && m.state === 'ready');
  // Without a method we can use there is nothing to confirm yet.
  const redirect = !!open && !!o && !offered;
  useEffect(() => {
    if (redirect) router.replace(OPTIONS);
  }, [redirect, router]);

  if (!open) return <ReleaseClosed data={data} />;
  if (!o || !offered || !route || !o.destination)
    return (
      <PayoutFrame title={releaseTitle(3, data.release?.additional)} step={3}>
        {query.isError ? (
          <p className="pay-error" role="alert">
            {apiErrorMessage(query.error, METHOD_COPY.loadFailed)}
          </p>
        ) : (
          <div className="acc-loading" role="status">
            <Loader2 className="acc-spin" aria-hidden />
            <span>Loading…</span>
          </div>
        )}
      </PayoutFrame>
    );
  return (
    <Details
      key={`${route}:${o.destination.country}:${o.destination.currency}`}
      release={open}
      options={o}
      route={route}
      destination={o.destination}
      retryEstimate={() => void query.refetch()}
    />
  );
}

/** City and postal code share a line (Figma G09). */
function rowsOf(fields: ReleaseField[]): ReleaseField[][] {
  const out: ReleaseField[][] = [];
  fields.forEach((f, i) => {
    if (f.key === 'bankPostalCode' && fields[i - 1]?.key === 'bankCity')
      out[out.length - 1].push(f);
    else out.push([f]);
  });
  return out;
}

function Details({
  release,
  options,
  route,
  destination: d,
  retryEstimate,
}: {
  release: PayoutRelease;
  options: PayoutOptions;
  route: PayoutRoute;
  destination: Destination;
  retryEstimate: () => void;
}) {
  const router = useRouter();
  const invalidate = useInvalidatePayout();
  const fields = useMemo(() => releaseFields(route, d), [route, d]);
  const [form, setForm] = useState<ReleaseBankInput>(() =>
    prefillFor(route, d, release.account ?? release.prefill, {
      postalCode: release.prefill.postalCode ?? null,
    })
  );
  // Complete details are shown for checking; anything else is a form.
  const [editing, setEditing] = useState(
    () => !validateReleaseBank(route, d, { ...form, eurConfirmed: true }).ok
  );
  const [errors, setErrors] = useState<ReleaseBankErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onReview =
    !editing && release.reviewRequired && release.route === route;
  const quote = route === 'B' ? options.quote : null;
  const single = options.methods.length === 1;
  const copy = route === 'B' ? T.managed : route === 'C' ? T.swift : T.sepa;
  const available = eur(options.amountEur);

  const set = (patch: Partial<ReleaseBankInput>) =>
    setForm((f) => ({ ...f, ...patch }));

  const fail = (e: ReleaseBankErrors) => {
    setErrors(e);
    const keys = Object.keys(e);
    if (keys.some((k) => k !== 'eurConfirmed')) setEditing(true);
    const order: string[] = ['accountHolder', 'bank'].concat(
      fields.map((f) => f.key),
      'eurConfirmed'
    );
    const first = order.filter((k) => keys.indexOf(k) >= 0)[0];
    // Once the form is on the page.
    window.setTimeout(() => document.getElementById(`pay-${first}`)?.focus());
  };

  const submit = async () => {
    setFormError(null);
    const local = validateReleaseBank(route, d, form);
    if (!local.ok) {
      fail(local.errors);
      return;
    }
    setBusy(true);
    try {
      const res = await payoutApi.saveBank(release.id, route, form);
      if (!res.ok) {
        fail(res.errors);
        return;
      }
      setErrors({});
      setEditing(false);
      await invalidate();
      if (!res.release.reviewRequired) router.push(`${REFUND}/sign`);
    } catch (e) {
      setFormError(apiErrorMessage(e, T.saveFailed));
    } finally {
      setBusy(false);
    }
  };

  const input = (key: 'accountHolder' | 'bank', label: string) => (
    <Field
      id={`pay-${key}`}
      label={label}
      value={form[key]}
      error={errors[key]}
      onChange={(v) => set({ [key]: v })}
    />
  );

  return (
    <PayoutFrame title={releaseTitle(3, release.additional)} step={3}>
      <div className="pay-strip">
        <span>
          {methodTitle(route, d)}
          {route === 'B' ? ` · ${T.managed.via}` : ''}
          {route === 'C' ? ` · ${T.swift.via}` : ''}
        </span>
        {single ? null : (
          <Link href={OPTIONS} className="pay-link">
            {T.changeMethod}
          </Link>
        )}
      </div>

      <Question
        title={copy.title}
        lead={
          route === 'B'
            ? T.managed.lead(currencyName(d.currency))
            : route === 'C'
              ? T.swift.lead
              : T.sepa.lead(available)
        }
      />

      {route === 'C' ? (
        <dl className="pay-available">
          <dt>{T.swift.available}</dt>
          <dd>{available}</dd>
        </dl>
      ) : null}
      {route === 'A' ? (
        <div className="pay-callout">
          <p className="pay-warn-title">{T.sepa.payout}</p>
          <p className="pay-callout-amount">{available}</p>
        </div>
      ) : null}

      {editing ? (
        <div className="pay-form">
          {route === 'A' ? (
            <p className="pay-body-text">{T.sepa.enter}</p>
          ) : (
            <div className="pay-ffield">
              <span className="pay-flabel">{T.country}</span>
              <p className="pay-finput pay-ffixed">
                <span>{countryName(d.country)}</span>
                <Link href={`${OPTIONS}?change=1`} className="pay-link">
                  {METHOD_COPY.change}
                  <span className="acc-sr-only"> bank country</span>
                </Link>
              </p>
            </div>
          )}
          {input('accountHolder', T.holder)}
          {route === 'A' ? null : input('bank', T.bank)}
          {rowsOf(fields).map((row) => (
            <div
              key={row[0].key}
              className={row.length > 1 ? 'pay-row2' : undefined}
            >
              {row.map((f) => (
                <Field
                  key={f.key}
                  id={`pay-${f.key}`}
                  label={f.label}
                  hint={f.hint}
                  options={f.options}
                  value={form[f.key] ?? ''}
                  error={errors[f.key]}
                  onChange={(v) => set({ [f.key]: v })}
                />
              ))}
            </div>
          ))}
          {route === 'A' ? input('bank', T.bank) : null}
        </div>
      ) : (
        <section
          className="pay-card pay-details"
          aria-labelledby="pay-details-title"
        >
          <div className="pay-card-head">
            <h2 id="pay-details-title" className="pay-card-title">
              {copy.card}
            </h2>
            <button
              type="button"
              className="pay-link"
              onClick={() => setEditing(true)}
            >
              {T.edit}
              <span className="acc-sr-only"> bank details</span>
            </button>
          </div>
          <dl>
            {[
              [T.country, countryName(accountCountry(route, d, form.account))],
              [T.holder, form.accountHolder],
              [T.bank, form.bank],
              ...fields.map((f) => [f.label, form[f.key] ?? '']),
            ]
              .filter(([, v]) => v)
              .map(([label, v]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
          </dl>
        </section>
      )}

      {quote ? (
        <div className="pay-callout">
          <p className="pay-estimate">
            <span>{T.managed.estimate}</span>
            <strong>{money(quote.estimate, quote.currency)}</strong>
          </p>
          <p className="pay-warn-text">
            {T.managed.included(tierText(quote), eur(quote.costEur))}
          </p>
        </div>
      ) : null}
      {route === 'B' && !quote ? (
        <div className="pay-warn" role="status">
          <div>
            <p className="pay-warn-title">{METHOD_COPY.unavailableTitle}</p>
            <p className="pay-warn-text">{METHOD_COPY.unavailable}</p>
            <button type="button" className="pay-link" onClick={retryEstimate}>
              {METHOD_COPY.tryAgain}
            </button>
          </div>
        </div>
      ) : null}

      {onReview ? (
        <div className="pay-warn" role="status">
          <div>
            <p className="pay-warn-title">{T.reviewTitle}</p>
            <p className="pay-warn-text">{T.review}</p>
            <Link href="/contact-us" className="pay-link">
              {T.contact}
            </Link>
          </div>
        </div>
      ) : (
        <>
          {route === 'C' ? (
            <div className="pay-stack-10">
              <label className="pay-confirm">
                <input
                  id="pay-eurConfirmed"
                  type="checkbox"
                  checked={form.eurConfirmed === true}
                  onChange={(e) => set({ eurConfirmed: e.target.checked })}
                />
                <span>{T.swift.confirm(d.currency === 'EUR')}</span>
              </label>
              {errors.eurConfirmed ? (
                <p className="pay-error" role="alert">
                  {errors.eurConfirmed}
                </p>
              ) : null}
            </div>
          ) : null}
          {formError ? (
            <p className="pay-error" role="alert">
              {formError}
            </p>
          ) : null}
          <button
            type="button"
            className="pay-cta pay-cta-wide"
            onClick={() => void submit()}
            disabled={busy || (route === 'B' && !quote)}
          >
            {busy ? T.saving : T.cta}
          </button>
        </>
      )}
      <div className="pay-links">
        <Link href={`${OPTIONS}?change=1`} className="pay-link">
          {T.change}
        </Link>
        <Link href={single ? REFUND : OPTIONS} className="pay-link">
          {single ? T.back : T.toOptions}
        </Link>
      </div>
    </PayoutFrame>
  );
}

function Field({
  id,
  label,
  value,
  onChange,
  error,
  hint,
  options,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  error?: string;
  hint?: string;
  options?: readonly string[];
}) {
  const common = {
    id,
    className: 'pay-finput',
    value,
    'aria-invalid': !!error || undefined,
    'aria-describedby': error ? `${id}-error` : hint ? `${id}-hint` : undefined,
  };
  return (
    <div className="pay-ffield">
      <label htmlFor={id} className="pay-flabel">
        {label}
      </label>
      {options ? (
        <select {...common} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose…</option>
          {options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      ) : (
        <input
          {...common}
          autoComplete="off"
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {error ? (
        <p className="pay-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="pay-fhint" id={`${id}-hint`}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}
