'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { apiErrorMessage } from '@/lib/account-api';
import payoutApi, {
  type PayoutOptions,
  type PayoutRoute,
  type PayoutState,
} from '@/lib/payout-api';
import { formatLongDate } from '../format';
import { countryName } from './bank-validation';
import {
  DESTINATION_COPY as D,
  METHOD_COPY as T,
  eur,
  illustrationOf,
  money,
  rateText,
  tierText,
} from './copy';
import { DestinationForm } from './DestinationForm';
import { Disclosure } from './Disclosure';
import { PayoutFrame, Question, releaseTitle } from './PayoutFrame';
import { ReleaseClosed } from './ReleaseClosed';
import { currencyName, type Destination } from './release-methods';
import { payoutKeys, usePayoutOptions } from './usePayout';

export const METHOD_PARAM: Record<PayoutRoute, string> = {
  B: 'managed',
  C: 'swift',
  A: 'sepa',
};

const SCREEN = '/account/payout/release/route';
const bankHref = (r: PayoutRoute) =>
  `/account/payout/release/bank?method=${METHOD_PARAM[r]}`;

/** Card title of a method; another one where nothing is converted. */
export function methodTitle(route: PayoutRoute, d: Destination): string {
  if (route === 'B') {
    const name = currencyName(d.currency);
    return T.managed.title(
      name === d.currency ? name : `${name} (${d.currency})`
    );
  }
  if (route === 'C')
    return d.currency === 'EUR' ? T.swift.titleEur : T.swift.title;
  return T.sepa.title;
}

/** "Indian rupees (INR)" */
function currencyLine(d: Destination): string {
  const name = currencyName(d.currency);
  return name === d.currency
    ? name
    : `${name.charAt(0).toUpperCase()}${name.slice(1)} (${d.currency})`;
}

/** Screen 3 · Choose a payout method (spec v1.5; Figma G05–G07). */
export function PayoutMethod({ data }: { data: PayoutState }) {
  const router = useRouter();
  const params = useSearchParams();
  const qc = useQueryClient();
  const release = data.release;
  const query = usePayoutOptions(release);
  const [choice, setChoice] = useState<PayoutRoute | null>(null);

  if (!release || release.status !== 'open')
    return <ReleaseClosed data={data} />;
  const o = query.data;
  if (!o)
    return (
      <PayoutFrame title={releaseTitle(3, data.release?.additional)} step={3}>
        {query.isError ? (
          <>
            <p className="pay-error" role="alert">
              {apiErrorMessage(query.error, T.loadFailed)}
            </p>
            <button
              type="button"
              className="pay-link"
              onClick={() => void query.refetch()}
            >
              {T.tryAgain}
            </button>
          </>
        ) : (
          <div className="acc-loading" role="status">
            <Loader2 className="acc-spin" aria-hidden />
            <span>Loading…</span>
          </div>
        )}
      </PayoutFrame>
    );

  // A hold: nothing to choose, and no hint at a way around it.
  if (o.restricted)
    return (
      <PayoutFrame title={releaseTitle(3, data.release?.additional)} step={3}>
        <Question title={T.checkTitle} lead={T.check} />
        <Link href="/account" className="pay-link">
          Back to your account
        </Link>
      </PayoutFrame>
    );

  const d = o.destination;
  if (!d || params?.get('change') === '1')
    return (
      <PayoutFrame title={releaseTitle(3, data.release?.additional)} step={3}>
        <Question title={D.title} lead={D.lead} />
        <DestinationForm
          initial={d}
          onSubmit={async (next) => {
            const options = await payoutApi.chooseDestination(release.id, next);
            qc.setQueryData(payoutKeys.options(release.id), options);
            void qc.invalidateQueries({ queryKey: payoutKeys.state() });
            setChoice(null);
            const [first] = options.methods;
            // One method only: nothing to choose.
            router.replace(
              options.methods.length === 1 && first.state === 'ready'
                ? bankHref(first.route)
                : SCREEN
            );
          }}
        />
        <Link
          href={d ? SCREEN : '/account/payout/release'}
          className="pay-link pay-link-center"
        >
          {T.back}
        </Link>
      </PayoutFrame>
    );

  const usable = (r: PayoutRoute) =>
    o.methods.some((m) => m.route === r && m.state === 'ready') &&
    (r !== 'B' || !!o.quote);
  const chosen = choice && usable(choice) ? choice : null;
  const [before, amount, after] = T.available(eur(o.amountEur));

  return (
    <PayoutFrame title={releaseTitle(3, data.release?.additional)} step={3}>
      <Question
        title={T.title}
        lead={
          <>
            {before}
            <strong>{amount}</strong>
            {after}
          </>
        }
      />
      <div className="pay-strip">
        <span>
          {o.saved
            ? `${o.saved.bank || 'Account'} •••• ${o.saved.lastFour}`
            : countryName(d.country)}
          {' · '}
          {currencyLine(d)}
        </span>
        <Link href={`${SCREEN}?change=1`} className="pay-link">
          {T.change}
          <span className="acc-sr-only"> bank account</span>
        </Link>
      </div>

      {o.unsupportedCurrency ? (
        <p className="pay-note" role="note">
          {T.unsupported(currencyName(o.unsupportedCurrency))}
        </p>
      ) : null}

      <div className="pay-methods" role="radiogroup" aria-label={T.title}>
        {o.methods.map((m) => (
          <MethodCard
            key={m.route}
            route={m.route}
            title={methodTitle(m.route, d)}
            disabled={!usable(m.route)}
            checked={chosen === m.route}
            onChoose={() => setChoice(m.route)}
            {...content(m.route, m.state, o, d)}
          />
        ))}
      </div>

      <div className="pay-actions">
        <button
          type="button"
          className="pay-cta pay-cta-wide"
          disabled={!chosen}
          onClick={() => chosen && router.push(bankHref(chosen))}
        >
          {T.cta}
        </button>
        <Link
          href="/account/payout/release"
          className="pay-link pay-link-center"
        >
          {T.back}
        </Link>
      </div>
    </PayoutFrame>
  );
}

/** What a card says inside its label, and what follows outside of it. */
function content(
  route: PayoutRoute,
  state: 'ready' | 'check',
  o: PayoutOptions,
  d: Destination
): { body?: ReactNode; more?: ReactNode } {
  if (state === 'check')
    return {
      body: (
        <>
          <span className="pay-method-strong">{T.checkTitle}</span>
          <span className="pay-method-text">{T.check}</span>
        </>
      ),
      more: route === 'B' ? <Founders /> : null,
    };
  if (route === 'A')
    return {
      body: (
        <>
          <span className="pay-method-amount">
            {T.sepa.payout} · {eur(o.amountEur)}
          </span>
          <span className="pay-method-text">{T.sepa.text}</span>
        </>
      ),
    };
  if (route === 'C')
    return d.currency === 'EUR'
      ? { body: <span className="pay-method-text">{T.swift.textEur}</span> }
      : {
          body: (
            <>
              <span className="pay-method-text">{T.swift.text}</span>
              <span className="pay-method-soft">{T.swift.charges}</span>
            </>
          ),
          more: (
            <Disclosure id="pay-bank-charges" title={T.swift.chargeTitle}>
              <p>{T.swift.charge}</p>
            </Disclosure>
          ),
        };
  const q = o.quote;
  if (!q) return { more: <Founders /> };
  const M = T.managed;
  const shown = illustrationOf(q);
  return {
    body: (
      <>
        <span className="pay-method-amount">
          {M.amount} · {eur(q.amountEur)}
        </span>
        <span className="pay-method-text">
          {M.cost(tierText(q), eur(q.costEur))}
        </span>
        {shown ? (
          <>
            <span className="pay-method-amount">
              {M.estimate} · {money(shown.estimate, q.currency)}
            </span>
            <span className="pay-method-strong">
              {M.rate} · {rateText(shown.clientRate, q.currency)}
            </span>
          </>
        ) : null}
        <span className="pay-method-soft">
          {shown
            ? M.basis(formatLongDate(shown.rateDate))
            : M.noEstimate(q.currency)}
        </span>
        <span className="pay-method-text">{M.compare}</span>
      </>
    ),
    more: (
      <>
        <Disclosure id="pay-rate" title={M.howTitle}>
          <div className="pay-rate">
            <p>{shown ? M.how(formatLongDate(shown.rateDate)) : M.howNoRate}</p>
            <dl>
              {shown ? (
                <>
                  <div>
                    <dt>{M.reference}</dt>
                    <dd>{rateText(shown.referenceRate, q.currency)}</dd>
                  </div>
                  <div>
                    <dt>{M.afterCost}</dt>
                    <dd>{rateText(shown.clientRate, q.currency)}</dd>
                  </div>
                </>
              ) : null}
              {M.tiers.map(([amount, percent]) => (
                <div key={amount} data-tier="true">
                  <dt>{amount}</dt>
                  <dd>{percent}</dd>
                </div>
              ))}
            </dl>
            <p className="pay-muted">{shown ? M.included : M.includedNoRate}</p>
          </div>
        </Disclosure>
        <Founders />
      </>
    ),
  };
}

function Founders() {
  return <p className="pay-founders">{T.managed.founders}</p>;
}

function MethodCard({
  route,
  title,
  disabled,
  checked,
  onChoose,
  body,
  more,
}: {
  route: PayoutRoute;
  title: string;
  disabled: boolean;
  checked: boolean;
  onChoose: () => void;
  body?: ReactNode;
  more?: ReactNode;
}) {
  return (
    <div
      className="pay-method"
      data-checked={checked ? 'true' : 'false'}
      data-disabled={disabled ? 'true' : 'false'}
    >
      <label className="pay-method-main">
        <input
          type="radio"
          name="method"
          value={METHOD_PARAM[route]}
          checked={checked}
          disabled={disabled}
          onChange={onChoose}
        />
        <span className="pay-radio" aria-hidden="true" />
        <span className="pay-method-body">
          <span className="pay-method-title">{title}</span>
          {body}
        </span>
      </label>
      {more ? <div className="pay-method-more">{more}</div> : null}
    </div>
  );
}
