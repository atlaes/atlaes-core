'use client';

/**
 * Calculator mode, screen 3 "Your estimate" (GPR_Calculator_Mode_Brief
 * 2026-11-13 v1.1, § 3). The last month is reused from screen 2; the
 * Months field also decides the 60-month rule for the eleven
 * citizenships (and Japanese living in Japan).
 */
import React from 'react';
import {
  getFirstMonthYears,
  useEligibilityCheck,
} from '@/hooks/useEligibilityCheck';
import { salaryInDm } from '@/lib/refund-estimate';
import StepCard from '../StepCard';
import { MonthYearField } from './fields';

export const ESTIMATE_COPY = {
  title: 'Your estimate',
  sub: 'Enter a few details to estimate your refund — your exact refund follows your official insurance record.',
  firstMonth: 'First month of German pension contributions',
  months: 'Contribution months',
  monthsHint:
    'Calculated from your dates. Full months without contributions in between? Lower the number — any month with one insured day counts.',
  region: 'Where in Germany did you work?',
  regionHint:
    'East = Brandenburg, Mecklenburg-Western Pomerania, Saxony, Saxony-Anhalt, Thuringia, East Berlin. If both, choose where you worked longest.',
  salary: (dm: boolean) => `Average gross monthly salary (${dm ? 'DM' : '€'})`,
  salaryHint:
    'Average monthly gross (Brutto) during your German employment — anything above the official ceiling is capped automatically.',
  salaryHintDm:
    'Your whole period was before 2002, so enter Deutsche Mark — we convert automatically.',
  /** The period starts before January 2002 and ends after it. */
  salaryHintMixed:
    'Convert any pay you received in Deutsche Mark to euros before working out your average. Divide the DM amount by 1.95583.',
  button: 'Calculate my refund →',
} as const;

const REGIONS = [
  { value: 'west' as const, label: 'West Germany' },
  { value: 'east' as const, label: 'East Germany' },
];

export default function EstimateStep() {
  const { formData, updateFormData, estimateFields: f } = useEligibilityCheck();

  return (
    <StepCard nextButtonText={ESTIMATE_COPY.button}>
      <div className="eligibility-form-section">
        <h2 className="eligibility-title">{ESTIMATE_COPY.title}</h2>
        <p className="eligibility-subtitle elig-estimate-sub">
          {ESTIMATE_COPY.sub}
        </p>

        <MonthYearField
          id="first-contribution"
          label={ESTIMATE_COPY.firstMonth}
          month={formData.firstContributionMonth}
          year={formData.firstContributionYear}
          years={getFirstMonthYears()}
          onChange={(m, y) =>
            updateFormData({
              firstContributionMonth: m,
              firstContributionYear: y,
            })
          }
          error={f.firstError}
        />

        <div className="eligibility-form-group">
          <label htmlFor="contribution-months" className="eligibility-label">
            {ESTIMATE_COPY.months}
          </label>
          <p
            id="contribution-months-hint"
            className="eligibility-helper-text elig-hint"
          >
            {ESTIMATE_COPY.monthsHint}
          </p>
          <input
            id="contribution-months"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            aria-describedby="contribution-months-hint"
            aria-invalid={f.monthsError ? true : undefined}
            className={
              'eligibility-input' +
              (f.monthsError ? ' eligibility-input-error' : '')
            }
            value={f.monthsValue}
            disabled={f.span === 0}
            onChange={(e) =>
              updateFormData({
                contributionMonths: e.target.value.replace(/[^\d]/g, ''),
                monthsEdited: true,
              })
            }
          />
          {f.monthsError ? (
            <p className="eligibility-error-message" role="alert">
              {f.monthsError}
            </p>
          ) : null}
        </div>

        <fieldset className="eligibility-form-group">
          <legend className="eligibility-label">{ESTIMATE_COPY.region}</legend>
          <p className="eligibility-helper-text elig-hint">
            {ESTIMATE_COPY.regionHint}
          </p>
          <div className="elig-pills" role="radiogroup">
            {REGIONS.map((r) => (
              <button
                key={r.value}
                type="button"
                role="radio"
                aria-checked={formData.region === r.value}
                className={
                  'elig-pill' + (formData.region === r.value ? ' active' : '')
                }
                onClick={() => updateFormData({ region: r.value })}
              >
                {r.label}
              </button>
            ))}
          </div>
        </fieldset>

        <div className="eligibility-form-group">
          <label htmlFor="average-salary" className="eligibility-label">
            {ESTIMATE_COPY.salary(f.salaryDm)}
          </label>
          <p
            id="average-salary-hint"
            className="eligibility-helper-text elig-hint"
          >
            {ESTIMATE_COPY.salaryHint}
            {f.salaryDm ? ' ' + ESTIMATE_COPY.salaryHintDm : ''}
            {f.span > 0 && !f.salaryDm && f.first && salaryInDm(f.first)
              ? ' ' + ESTIMATE_COPY.salaryHintMixed
              : ''}
          </p>
          <input
            id="average-salary"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder="e.g. 4500"
            aria-describedby="average-salary-hint"
            className="eligibility-input"
            value={formData.salary}
            onChange={(e) =>
              updateFormData({
                salary: e.target.value.replace(/[^\d.,]/g, ''),
              })
            }
          />
        </div>
      </div>
    </StepCard>
  );
}
