'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import ClaimsStepContainer from '../ClaimsStepContainer';
import {
  useClaimQuery,
  useUpdateClaimMutation,
  useCompleteStepMutation,
} from '@/lib/queries/claims-queries';
import { useClaimsStore } from '@/lib/stores/claims-store';
import { COUNTRY_OPTIONS } from '@/content/offices';
import { countryCode } from '@/components/account/payout/bank-validation';
import {
  INTAKE_COPY,
  intakePlan,
  suggestedCurrency,
  validateIntakeBank,
  type IntakeBankResult,
  type IntakeField,
  type IntakeFieldKey,
} from '@/components/account/payout/intake-profiles';
import { CURRENCY_CODES, currencyLabel } from './currency-list';

/**
 * Payout account (claim intake, F2 O07b / S08). Johannes, Slack 16 Dec
 * 2026, GPR-Payout-Fields-v2: bank country, currency, holder and bank
 * name, plus the local details of the currency profile for that country.
 * SWIFT/BIC, tax ID and phone are asked at the escrow release, except on
 * the EUR SWIFT route. A currency we can't pay out proposes EUR (O07c);
 * "Add bank details later" stays available. Rules:
 * components/account/payout/intake-profiles.ts (shared with the backend).
 */

type FormState = {
  bankCountry: string;
  currency: string;
  accountHolderName: string;
  bankName: string;
  account: string;
  routing: string;
  accountType: string;
  iban: string;
  swiftBic: string;
  identifier: string;
};

type ErrorKey = keyof IntakeBankResult['errors'];

const EMPTY: FormState = {
  bankCountry: '',
  currency: '',
  accountHolderName: '',
  bankName: '',
  account: '',
  routing: '',
  accountType: '',
  iban: '',
  swiftBic: '',
  identifier: '',
};

const ACCOUNT_KEYS: IntakeFieldKey[] = [
  'account',
  'routing',
  'accountType',
  'iban',
  'swiftBic',
  'identifier',
];

interface BankDetailsProps {
  claimId: string;
}

export default function BankDetails({ claimId }: BankDetailsProps) {
  const { data: claim } = useClaimQuery(claimId);
  const updateMutation = useUpdateClaimMutation();
  const completeMutation = useCompleteStepMutation();
  const { goToNextStep } = useClaimsStore();

  const [form, setForm] = useState<FormState>(EMPTY);
  const [currencyText, setCurrencyText] = useState('');
  // The client chose a currency: stop suggesting one from the country.
  const [currencyChosen, setCurrencyChosen] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<ErrorKey, string>>>({});
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!claim || loaded) return;
    const stored = countryCode(claim.bankCountry) ?? '';
    const residence = countryCode(claim.currentCountry) ?? '';
    const bankCountry = stored || residence;
    const currency = (
      claim.requestedCurrency ||
      claim.preferredCurrency ||
      (bankCountry ? suggestedCurrency(bankCountry) : '') ||
      ''
    ).toUpperCase();
    const number = claim.iban || claim.accountNumber || '';
    setForm({
      bankCountry,
      currency,
      accountHolderName:
        claim.accountHolderName ||
        [claim.firstName, claim.lastName].filter(Boolean).join(' '),
      bankName: claim.bankName || '',
      account: number,
      routing: claim.bankRoutingCode || claim.bsb || '',
      accountType: claim.bankAccountType || '',
      iban: claim.iban || '',
      swiftBic: claim.swiftBic || '',
      identifier: number,
    });
    setCurrencyText(currency ? currencyLabel(currency) : '');
    setCurrencyChosen(!!(claim.requestedCurrency || claim.preferredCurrency));
    setLoaded(true);
  }, [claim, loaded]);

  const plan = useMemo(
    () => intakePlan(form.bankCountry, form.currency),
    [form.bankCountry, form.currency]
  );

  const set = (key: keyof FormState, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    if (errors[key as ErrorKey])
      setErrors((prev) => ({ ...prev, [key]: undefined }));
  };

  const onCountry = (code: string) => {
    setForm((prev) => {
      const next = { ...prev, bankCountry: code };
      if (!currencyChosen) next.currency = suggestedCurrency(code) ?? '';
      return next;
    });
    if (!currencyChosen) {
      const s = suggestedCurrency(code);
      setCurrencyText(s ? currencyLabel(s) : '');
    }
    setErrors({});
  };

  const onCurrencyText = (text: string) => {
    setCurrencyText(text);
    const code = text.trim().slice(0, 3).toUpperCase();
    const known = CURRENCY_CODES.indexOf(code) >= 0;
    setCurrencyChosen(true);
    set('currency', known ? code : '');
    if (known && text.trim().length === 3) setCurrencyText(currencyLabel(code));
  };

  /** "Use another account": clear the account, keep the person's name. */
  const useAnotherAccount = () => {
    setForm((prev) => ({
      ...EMPTY,
      accountHolderName: prev.accountHolderName,
    }));
    setCurrencyText('');
    setCurrencyChosen(false);
    setErrors({});
  };

  const isSubmitting = updateMutation.isPending || completeMutation.isPending;

  const handleContinue = async () => {
    const result = validateIntakeBank(form);
    if (!result.ok || !result.record) {
      setErrors(result.errors);
      return;
    }
    const r = result.record;
    // The bank city was asked before Dec 2026; keep it while the bank stays.
    const sameBank =
      (claim?.bankName || '').trim() === r.bankName &&
      (countryCode(claim?.bankCountry) ?? '') === r.bankCountry;
    await updateMutation.mutateAsync({
      claimId,
      data: {
        bankCountry: r.bankCountry,
        requestedCurrency: r.requestedCurrency,
        preferredCurrency: r.preferredCurrency,
        accountHolderName: r.accountHolderName,
        bankName: r.bankName,
        // '' clears what an earlier choice left behind.
        iban: r.iban,
        accountNumber: r.accountNumber,
        bankRoutingCode: r.bankRoutingCode,
        bsb: r.bsb,
        bankAccountType: r.bankAccountType,
        swiftBic: r.swiftBic,
        ...(sameBank ? {} : { bankCity: '' }),
        bankDetailsDeferred: false,
      },
    });
    await completeMutation.mutateAsync({ claimId, stepName: 'bankDetails' });
    goToNextStep();
  };

  /** "Add bank details later": the release step asks for the account. */
  const handleLater = async () => {
    await updateMutation.mutateAsync({
      claimId,
      data: { bankDetailsDeferred: true },
    });
    await completeMutation.mutateAsync({ claimId, stepName: 'bankDetails' });
    goToNextStep();
  };

  const valueOf = (key: IntakeFieldKey) => form[key as keyof FormState] ?? '';

  const renderField = (f: IntakeField) => {
    const id = `bank-${f.key}`;
    const error = errors[f.key];
    const label = (
      <label htmlFor={id} className="claims-label">
        {f.label}{' '}
        {f.required ? (
          <span className="claims-required">*</span>
        ) : (
          !/\(/.test(f.label) && '(optional)'
        )}
      </label>
    );
    if (f.options) {
      return (
        <div className="claims-form-group" key={f.key}>
          {label}
          <select
            id={id}
            value={valueOf(f.key)}
            onChange={(e) => set(f.key as keyof FormState, e.target.value)}
            className={`claims-select ${error ? 'error' : ''}`}
            disabled={isSubmitting}
          >
            <option value="">Select</option>
            {f.options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
          {f.hint && <span className="claims-help-text">{f.hint}</span>}
          {error && <span className="claims-error-text">{error}</span>}
        </div>
      );
    }
    const upper =
      f.key === 'iban' || f.key === 'swiftBic' || f.key === 'routing';
    return (
      <div className="claims-form-group" key={f.key}>
        {label}
        <input
          type="text"
          id={id}
          value={valueOf(f.key)}
          onChange={(e) =>
            set(
              f.key as keyof FormState,
              upper ? e.target.value.toUpperCase() : e.target.value
            )
          }
          className={`claims-input ${error ? 'error' : ''}`}
          autoComplete="off"
          spellCheck={false}
          disabled={isSubmitting}
        />
        {f.hint && <span className="claims-help-text">{f.hint}</span>}
        {error && <span className="claims-error-text">{error}</span>}
      </div>
    );
  };

  const fallbackActions = (
    <p className="claims-notice-text" style={{ marginTop: '0.5rem' }}>
      <button
        type="button"
        className="claims-btn-link"
        onClick={useAnotherAccount}
        disabled={isSubmitting}
      >
        {INTAKE_COPY.actions[0]}
      </button>
      {' · '}
      <button
        type="button"
        className="claims-btn-link"
        onClick={() => void handleLater()}
        disabled={isSubmitting}
      >
        {INTAKE_COPY.actions[1]}
      </button>
    </p>
  );

  const notice = (() => {
    if (!plan.notice) return null;
    if (plan.branch === 'unmapped' || plan.branch === 'eur') {
      return (
        <div className="claims-info-box claims-form-group">
          <p className="claims-info-box-text" style={{ fontStyle: 'normal' }}>
            <Info className="w-4 h-4 inline mr-1 text-blue-500" />
            {plan.notice.body}
          </p>
        </div>
      );
    }
    return (
      <div className="claims-notice claims-form-group" role="status">
        <AlertTriangle className="w-5 h-5 claims-notice-icon" />
        <div className="claims-notice-content">
          {plan.notice.title && (
            <p className="claims-notice-title">{plan.notice.title}</p>
          )}
          <p className="claims-notice-text">{plan.notice.body}</p>
          {fallbackActions}
        </div>
      </div>
    );
  })();

  // The holder and bank name sit with the account fields; a review case
  // shows only the notice.
  const showAccount = plan.branch !== 'incomplete' && plan.canSave;
  const accountFields = plan.fields.filter((f) => ACCOUNT_KEYS.includes(f.key));

  return (
    <ClaimsStepContainer
      claimId={claimId}
      stepName="bankDetails"
      title="Where would you like to receive your refund?"
      description="Your refund is first paid into our partner law firm's escrow account. Enter the bank account where you would like to receive your money. You'll be able to confirm or update these details before authorising your payout."
      canContinue={!isSubmitting && plan.canSave}
      onContinue={handleContinue}
      continueText="Save and continue"
      showSkip
      skipText="Add bank details later"
      onSkip={handleLater}
    >
      <form className="claims-form" onSubmit={(e) => e.preventDefault()}>
        <div className="claims-form-group">
          <label htmlFor="bank-country" className="claims-label">
            Bank account country <span className="claims-required">*</span>
          </label>
          <select
            id="bank-country"
            value={form.bankCountry}
            onChange={(e) => onCountry(e.target.value)}
            className={`claims-select ${errors.bankCountry ? 'error' : ''}`}
            disabled={isSubmitting}
          >
            <option value="">Select country</option>
            {COUNTRY_OPTIONS.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </select>
          {errors.bankCountry && plan.canSave && (
            <span className="claims-error-text">{errors.bankCountry}</span>
          )}
        </div>

        <div className="claims-form-group">
          <label htmlFor="bank-currency" className="claims-label">
            Preferred currency <span className="claims-required">*</span>
          </label>
          <input
            id="bank-currency"
            list="bank-currency-options"
            value={currencyText}
            onChange={(e) => onCurrencyText(e.target.value)}
            onBlur={() =>
              setCurrencyText(form.currency ? currencyLabel(form.currency) : '')
            }
            placeholder="Search for a currency"
            className={`claims-input ${errors.currency ? 'error' : ''}`}
            autoComplete="off"
            disabled={isSubmitting}
          />
          <datalist id="bank-currency-options">
            {CURRENCY_CODES.map((code) => (
              <option key={code} value={currencyLabel(code)} />
            ))}
          </datalist>
          {plan.branch === 'unsupported' && (
            <span className="claims-help-text">
              Your refund will be sent in: EUR
            </span>
          )}
          {errors.currency && (
            <span className="claims-error-text">{errors.currency}</span>
          )}
        </div>

        {notice}

        {showAccount && (
          <>
            <div className="claims-form-group">
              <label htmlFor="bank-holder" className="claims-label">
                Account holder <span className="claims-required">*</span>
              </label>
              <input
                type="text"
                id="bank-holder"
                value={form.accountHolderName}
                onChange={(e) => set('accountHolderName', e.target.value)}
                placeholder="Name as it appears on your bank account"
                className={`claims-input ${errors.accountHolderName ? 'error' : ''}`}
                disabled={isSubmitting}
              />
              {errors.accountHolderName && (
                <span className="claims-error-text">
                  {errors.accountHolderName}
                </span>
              )}
            </div>

            <div className="claims-form-group">
              <label htmlFor="bank-name" className="claims-label">
                Bank name <span className="claims-required">*</span>
              </label>
              <input
                type="text"
                id="bank-name"
                value={form.bankName}
                onChange={(e) => set('bankName', e.target.value)}
                className={`claims-input ${errors.bankName ? 'error' : ''}`}
                disabled={isSubmitting}
              />
              {errors.bankName && (
                <span className="claims-error-text">{errors.bankName}</span>
              )}
            </div>

            {accountFields.map(renderField)}
          </>
        )}
      </form>
    </ClaimsStepContainer>
  );
}
