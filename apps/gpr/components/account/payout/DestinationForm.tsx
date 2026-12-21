'use client';

import { useState, type FormEvent } from 'react';
import { CountryCombobox } from '@/components/eligibility/CountryCombobox';
import {
  CURRENCY_CODES,
  currencyLabel,
} from '@/components/claims/steps/currency-list';
import { apiErrorMessage } from '@/lib/account-api';
import { DESTINATION_COPY as T } from './copy';
import { normaliseCurrency } from './currency-routing';
import type { Destination } from './release-methods';

/** "AUD", "AUD · Australian dollar" or a typed "Australian dollar". */
export function currencyFrom(text: string): string | null {
  const t = text.trim();
  const code = normaliseCurrency(t.slice(0, 3));
  if (
    CURRENCY_CODES.indexOf(code) >= 0 &&
    (t.length === 3 || t === currencyLabel(code))
  )
    return code;
  const name = t.toLowerCase();
  const hit = CURRENCY_CODES.filter(
    (c) => currencyLabel(c).slice(6).toLowerCase() === name
  )[0];
  return name && hit ? hit : null;
}

/** "Where is your bank account?" (spec v1.5, screen 3; Figma G07). */
export function DestinationForm({
  initial,
  onSubmit,
}: {
  initial: Destination | null;
  onSubmit: (d: Destination) => Promise<void>;
}) {
  const [country, setCountry] = useState<string | null>(
    initial?.country ?? null
  );
  const [currency, setCurrency] = useState(
    initial ? currencyLabel(initial.currency) : ''
  );
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const code = currencyFrom(currency);
  const countryError = tried && !country;
  const currencyError = tried && !code;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    setError(null);
    if (!country || !code) return;
    setBusy(true);
    try {
      await onSubmit({ country, currency: code });
    } catch (err) {
      setError(apiErrorMessage(err, 'Your choice could not be saved.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="pay-form" onSubmit={(e) => void submit(e)} noValidate>
      <div>
        <CountryCombobox
          id="pay-dest-country"
          label={T.country}
          value={country}
          onChange={setCountry}
          top={[]}
          invalid={countryError}
          placeholder={T.placeholder}
          fieldClassName="pay-ffield"
          labelClassName="pay-flabel"
          inputClassName="pay-finput"
        />
        {countryError ? (
          <p className="pay-error" role="alert">
            {T.countryError}
          </p>
        ) : null}
      </div>
      <div className="pay-ffield">
        <label className="pay-flabel" htmlFor="pay-dest-currency">
          {T.currency}
        </label>
        <input
          id="pay-dest-currency"
          className="pay-finput"
          list="pay-currencies"
          autoComplete="off"
          placeholder={T.placeholder}
          value={currency}
          aria-invalid={currencyError || undefined}
          aria-describedby={
            currencyError ? 'pay-dest-currency-error' : undefined
          }
          onChange={(e) => setCurrency(e.target.value)}
          onBlur={() => code && setCurrency(currencyLabel(code))}
          // Typing replaces the old value instead of adding to it.
          onFocus={(e) => e.currentTarget.select()}
        />
        <datalist id="pay-currencies">
          {CURRENCY_CODES.map((c) => (
            <option key={c} value={currencyLabel(c)} />
          ))}
        </datalist>
        {currencyError ? (
          <p className="pay-error" role="alert" id="pay-dest-currency-error">
            {T.currencyError}
          </p>
        ) : null}
      </div>
      {error ? (
        <p className="pay-error" role="alert">
          {error}
        </p>
      ) : null}
      <button type="submit" className="pay-cta pay-cta-wide" disabled={busy}>
        {T.cta}
      </button>
    </form>
  );
}
