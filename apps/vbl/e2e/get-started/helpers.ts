import { Page, expect } from '@playwright/test';
import { existsSync } from 'fs';
import path from 'path';

// ============================================================
// Constants
// ============================================================

export const GET_STARTED_URL = '/get-started';
export const TEST_EMAIL = 'kalibuas@gmail.com';
export const TEST_PASSPORT_PATH = path.join(__dirname, '../../public/USA.pdf');

// ============================================================
// Eligibility Nav Helpers
// ============================================================

async function clearFlowPersistence(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const hadState = !!(
      window.sessionStorage.getItem('vbl_eligibility_v1') ||
      window.sessionStorage.getItem('vbl_onboarding_v1') ||
      window.localStorage.getItem('vbl_flow_identity_v1')
    );
    window.sessionStorage.removeItem('vbl_eligibility_v1');
    window.sessionStorage.removeItem('vbl_onboarding_v1');
    window.localStorage.removeItem('vbl_flow_identity_v1');
    return hadState;
  });
}

export async function seedCalculatorOrigin(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem(
      'vbl_flow_identity_v1',
      JSON.stringify({
        version: 1,
        pensionType: 'public',
        pensionProvider: 'VBLklassik',
        origin: 'calculator',
      })
    );
  });
}

export async function navigateToGetStarted(page: Page) {
  // Task 13 (client item 22): /get-started now persists flow position to
  // sessionStorage so an in-tab refresh resumes instead of resetting. That
  // persistence intentionally also survives a plain re-navigation to the
  // same URL within the same tab (sessionStorage isn't refresh-specific),
  // which every caller of this helper relies on NOT happening — it always
  // asserts the fresh "What do you want to start?" screen. Tests that want
  // to exercise refresh-resumes-progress use `page.reload()` directly after
  // an initial `navigateToGetStarted`, so clearing here only ever discards
  // state left over from a previous test/action in the same tab.
  //
  // Clearing then re-navigating is occasionally racy in this harness (a few
  // specs that register page.route() mocks before re-calling this helper
  // can otherwise still see the pre-clear state survive a single
  // clear-then-goto pass), so this retries the clear/goto cycle a few times
  // until the start screen is actually reached rather than asserting once.
  await page.goto(GET_STARTED_URL);
  for (let attempt = 0; attempt < 3; attempt++) {
    const hadPersistedState = await clearFlowPersistence(page);
    if (!hadPersistedState) break;
    // Use goto() again rather than page.reload(): Chromium can serve a
    // reload from the back/forward cache, which restores the page's
    // in-memory JS state (including the write-through effect's closure
    // over the pre-clear React state) and re-writes the very keys we just
    // removed before the app re-reads sessionStorage — a plain goto()
    // always re-runs scripts from scratch, which reload() does not
    // guarantee.
    await page.goto(GET_STARTED_URL);
    const stillPersisted = await page.evaluate(
      () => !!window.sessionStorage.getItem('vbl_eligibility_v1')
    );
    if (!stillPersisted) break;
  }
  await expect(
    page.getByRole('heading', { name: 'What do you want to start?' })
  ).toBeVisible({ timeout: 10_000 });
}

export async function selectEmploymentType(
  page: Page,
  type:
    | 'Public sector'
    | 'VBL / ZVK Refund'
    | 'Stage / Performing Arts/ Orchestra'
    | 'VddB / VddKO Refund'
    | 'Private Sector'
    | 'bAV / Company Pension Cash-Out'
) {
  const labelByLegacyName: Record<string, string> = {
    'Public sector': 'VBL / ZVK Refund',
    'Stage / Performing Arts/ Orchestra': 'VddB / VddKO Refund',
    'Private Sector': 'bAV / Company Pension Cash-Out',
  };
  const label = labelByLegacyName[type] ?? type;

  await page.getByRole('button', { name: new RegExp(label, 'i') }).click();
  await page.getByRole('button', { name: /Start check|Continue/i }).click();
}

export async function selectPublicEntryPath(
  page: Page,
  path: 'Upload document' | 'Answer questions' = 'Answer questions'
) {
  await expect(
    page.getByRole('heading', {
      name: 'Upload your pension document or continue manually',
    })
  ).toBeVisible({ timeout: 5_000 });
  await page.getByRole('button', { name: new RegExp(path, 'i') }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
}

export async function selectPrivateEntryPath(
  page: Page,
  path: 'Upload document' | 'Answer questions' = 'Answer questions'
) {
  await expect(
    page.getByRole('heading', {
      name: 'Upload your pension statement or continue manually',
    })
  ).toBeVisible({ timeout: 5_000 });
  await page.getByRole('button', { name: new RegExp(path, 'i') }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
}

export async function selectFederalState(page: Page, state: string) {
  await expect(
    page.getByRole('heading', { name: /Where was your.*employer located/ })
  ).toBeVisible({ timeout: 5_000 });
  await page.locator('select').selectOption(state);
  await page.getByRole('button', { name: 'Continue' }).click();
}

export async function selectPensionProvider(page: Page, provider: string) {
  await expect(
    page.getByRole('heading', {
      name: /Select your company pension/,
    })
  ).toBeVisible({ timeout: 5_000 });
  await page.locator('select').selectOption(provider);
  await page.getByRole('button', { name: 'Continue' }).click();
}

export async function selectPensionScheme(
  page: Page,
  plan: 'VBLklassik' | 'VBLextra'
) {
  await expect(
    page.getByRole('heading', {
      name: /Select your company pension|Select your pension scheme/,
    })
  ).toBeVisible({ timeout: 5_000 });
  await page.getByText(plan).click();
  await page.getByRole('button', { name: 'Continue' }).click();
}

export async function selectContributionPeriod(
  page: Page,
  consecutive: 'Yes' | 'No'
) {
  await expect(
    page.getByRole('heading', {
      name: /VBL contribution period|Contribution period/,
    })
  ).toBeVisible({ timeout: 5_000 });
  await page.getByRole('button', { name: consecutive, exact: true }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
}

export async function selectContributionDuration(
  page: Page,
  duration: 'Less than 36 months' | '36 to 59 months' | '60 months or more'
) {
  await expect(
    page.getByRole('heading', {
      name: /How many months did you (pay into VBL|contribute) in total/,
    })
  ).toBeVisible({ timeout: 5_000 });
  await page.getByText(duration).click();
  await page.getByRole('button', { name: 'Continue' }).click();
}

// Figma 1858-711 (tester feedback 2026-08-04): the final public-sector
// questionnaire between the contribution-duration step and the result.
export async function completePublicFinalQuestions(
  page: Page,
  answers: ('Yes' | 'No')[] = ['No', 'No', 'No', 'No']
) {
  await expect(
    page.getByRole('heading', {
      name: 'A few more details about your public-sector pension',
    })
  ).toBeVisible({ timeout: 5_000 });
  const fieldsets = page.locator('fieldset');
  for (let i = 0; i < answers.length; i++) {
    await fieldsets.nth(i).getByLabel(answers[i], { exact: true }).check();
  }
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
}

// Figma 2346-5922: the upload path ends on a two-question screen instead of
// the manual four-question one.
export async function completePublicUploadFinalQuestions(
  page: Page,
  answers: ('Yes' | 'No')[] = ['No', 'No']
) {
  await expect(
    page.getByRole('heading', {
      name: /A few more details about your (VBL|ZVK|VBL\/ZVK) insurance/,
    })
  ).toBeVisible({ timeout: 5_000 });
  const fieldsets = page.locator('fieldset');
  await expect(fieldsets).toHaveCount(answers.length);
  for (let i = 0; i < answers.length; i++) {
    await fieldsets.nth(i).getByLabel(answers[i], { exact: true }).check();
  }
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
}

// Figma 2346-27200: every VddB/VddKO claimant who passed the contribution
// checks answers the disability / mandatory-insurance questions before the
// result (QA board 2026-11-12).
export async function completeStageFinalQuestions(
  page: Page,
  answers: ('Yes' | 'No')[] = ['No', 'No'],
  provider: 'VddB' | 'VddKO' | RegExp = /VddB|VddKO/
) {
  const name =
    typeof provider === 'string'
      ? `A few more details about your ${provider} insurance`
      : new RegExp(
          `A few more details about your (${provider.source}) insurance`
        );
  await expect(page.getByRole('heading', { name })).toBeVisible({
    timeout: 5_000,
  });
  const fieldsets = page.locator('fieldset');
  await expect(fieldsets).toHaveCount(answers.length);
  for (let i = 0; i < answers.length; i++) {
    await fieldsets.nth(i).getByLabel(answers[i], { exact: true }).check();
  }
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
}

export async function selectStagePensionDetails(
  page: Page,
  provider: 'VddB' | 'VddKO'
) {
  await expect(
    page.getByRole('heading', {
      name: 'Select your stage or orchestra pension',
    })
  ).toBeVisible({ timeout: 5_000 });
  await page.locator('select').selectOption(provider);
  await page.getByRole('button', { name: 'Continue' }).click();
}

export async function selectStageContributionDuration(
  page: Page,
  duration:
    | 'Less than 12 months'
    | '12 to 35 months'
    | '36 to 119 months'
    | '120 months or more'
    | 'Less than 60 months'
    | '60 months or more'
    | 'Less than 36 months'
    | '36 months or more'
) {
  await expect(
    page.getByRole('heading', {
      name: /How many (VddB|VddKO|VddB\/VddKO) contribution months (do you have in total|did you have since 1 January (2001|2018))/,
    })
  ).toBeVisible({ timeout: 5_000 });
  await page.getByText(duration).click();
  await page.getByRole('button', { name: 'Continue' }).click();
}

export async function selectEmploymentEndDate(
  page: Page,
  month: string,
  year: string
) {
  await expect(
    page.getByRole('heading', {
      name: /When did (this|your) employment end\?/,
    })
  ).toBeVisible({ timeout: 5_000 });
  const selects = page.locator('select');
  await selects.nth(0).selectOption(month);
  await selects.nth(1).selectOption(year);
  await page.getByRole('button', { name: 'Continue' }).click();
}

export async function selectPrivatePensionProvider(
  page: Page,
  provider: 'Allianz' | 'Axa' | 'BVV' | 'Swiss_Life' | 'Other',
  otherName?: string
) {
  // Figma 1451-2591 / 1156-3132 (tester feedback 2026-08-04)
  await expect(
    page.getByRole('heading', {
      name: 'Who is your bAV provider?',
    })
  ).toBeVisible({ timeout: 5_000 });
  await page.getByLabel('Pension provider').selectOption(provider);
  if (provider === 'Other' && otherName) {
    await page.getByPlaceholder('Enter pension provider name').fill(otherName);
  }
  await page.getByRole('button', { name: 'Continue' }).click();
}

export async function selectPrivateStatePensionRefund(
  page: Page,
  received: 'Yes' | 'No'
) {
  await expect(
    page.getByRole('heading', {
      name: 'Have you already received your German state pension refund?',
    })
  ).toBeVisible({ timeout: 5_000 });
  // Figma 1156-3069 (tester feedback 2026-08-04): plain Yes/No buttons.
  await page.getByRole('button', { name: received, exact: true }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
}

export async function fillPrivateStatementAmount(
  page: Page,
  options: {
    statementAmount?: string;
    valueType: 'capital_amount' | 'monthly_pension' | 'not_found';
  }
) {
  await expect(
    page.getByRole('heading', {
      name: 'What amount is shown on your bAV statement?',
    })
  ).toBeVisible({ timeout: 5_000 });

  const optionLabelByValueType: Record<typeof options.valueType, string> = {
    monthly_pension: 'Projected monthly pension',
    capital_amount: 'Capital amount / one-time value',
    not_found: "I can't find an amount",
  };
  await page
    .getByRole('button', { name: optionLabelByValueType[options.valueType] })
    .click();

  if (options.statementAmount && options.valueType === 'monthly_pension') {
    await page
      .getByLabel('Projected monthly pension at retirement')
      .fill(options.statementAmount);
  }
  if (options.statementAmount && options.valueType === 'capital_amount') {
    await page
      .getByLabel('Capital amount / one-time value')
      .fill(options.statementAmount);
  }
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
}

// ============================================================
// Result Assertions
// ============================================================

export async function expectEligibleResult(page: Page) {
  await expect(
    page.getByRole('heading', {
      name: /eligible to continue|bAV cash-out can be started through CompanyPension|refund can be started/i,
    })
  ).toBeVisible({ timeout: 5_000 });
  await expect(
    page.getByRole('button', {
      name: /Continue securely|Start bAV cash-out|Create (your )?secure claim/i,
    })
  ).toBeVisible();
}

export async function expectNotEligibleResult(page: Page) {
  await expect(
    page.getByRole('heading', {
      name: /not eligible|cannot currently be started/i,
    })
  ).toBeVisible({ timeout: 5_000 });
  // "Return to homepage" (ZVK rejection, Figma 455-15644) renders as a link;
  // every other rejection action is a button.
  await expect(
    page
      .locator('a, button')
      .filter({
        hasText:
          /Go back|Return to start|Return to homepage|Go back and edit answers/i,
      })
      .first()
  ).toBeVisible();
}

export async function expectWaitingResult(page: Page) {
  await expect(
    page.getByRole('heading', {
      name: /Your company pension payout is not yet available|Your refund cannot be started yet/,
    })
  ).toBeVisible({ timeout: 5_000 });
  await expect(
    page.getByRole('button', {
      name: /Notify me when (I'm eligible|I can start)/i,
    })
  ).toBeVisible();
}

// ============================================================
// Composite Helpers — Navigate to Eligible Result
// ============================================================

export async function navigatePublicSectorToEligible(page: Page) {
  await navigateToGetStarted(page);
  await selectEmploymentType(page, 'VBL / ZVK Refund');
  await selectPublicEntryPath(page, 'Answer questions');
  await selectFederalState(page, 'North Rhine-Westphalia');
  await selectPensionProvider(page, 'VBL');
  await selectPensionScheme(page, 'VBLklassik');
  // Pre-2018 end date: the consecutive-contribution question is skipped, so
  // the flow goes straight from employment end date to contribution duration.
  await selectEmploymentEndDate(page, 'January', '2017');
  await selectContributionDuration(page, 'Less than 36 months');
  await completePublicFinalQuestions(page);
  await expectEligibleResult(page);
}

export async function navigateStageToEligible(page: Page) {
  await navigateToGetStarted(page);
  await selectEmploymentType(page, 'Stage / Performing Arts/ Orchestra');
  await selectPublicEntryPath(page, 'Answer questions');
  await selectStagePensionDetails(page, 'VddB');
  await selectStageContributionDuration(page, '12 to 35 months');
  // Use a date far enough in the past to avoid the 24-month wait
  await selectEmploymentEndDate(page, 'January', '2020');
  await completeStageFinalQuestions(page, ['No', 'No'], 'VddB');
  await expectEligibleResult(page);
}

export async function navigatePrivateSectorToEligible(page: Page) {
  await navigateToGetStarted(page);
  await selectEmploymentType(page, 'Private Sector');
  await selectPrivateEntryPath(page, 'Answer questions');
  await selectPrivateStatePensionRefund(page, 'No');
  await selectPrivatePensionProvider(page, 'BVV');
  await fillPrivateStatementAmount(page, {
    statementAmount: '12400',
    valueType: 'capital_amount',
  });
  await expectEligibleResult(page);
}

// ============================================================
// Onboarding Nav Helpers
// ============================================================

export async function completeCreateAccount(page: Page, email?: string) {
  await expect(
    page.getByRole('heading', { name: 'Create your secure claim' })
  ).toBeVisible({ timeout: 10_000 });
  await page.getByLabel('Email address').fill(email ?? TEST_EMAIL);
  await page.getByRole('button', { name: /Continue with email/i }).click();
}

export async function completePayment(page: Page) {
  // Payment.tsx branches its heading on pensionType: public/stage claimants
  // see "Start your refund claim" (VBL-1); bAV/private claimants see
  // "Start your bAV cash-out request" (VBL-26). Accept either so this
  // shared helper works for both flows.
  await expect(
    page.getByRole('heading', {
      name: /Start your (refund claim|bAV cash-out request)/i,
    })
  ).toBeVisible({ timeout: 10_000 });
  // Button label also branches: public/stage "Pay €199 deposit", bAV/private
  // "Pay €199 deposit and continue" — match on the common "Pay €199" prefix.
  // The bAV paygate additionally gates the button behind two consent
  // checkboxes (Figma 1156-4761) — check any that are present.
  const consentBoxes = page.getByRole('checkbox');
  const consentCount = await consentBoxes.count();
  for (let i = 0; i < consentCount; i++) {
    await consentBoxes.nth(i).check();
  }
  await page.getByRole('button', { name: /Pay €199/i }).click();
  // Wait for processing to finish — simulated 1.5s delay
  await expect(
    page.getByRole('heading', { name: /passport|Upload/i })
  ).toBeVisible({ timeout: 10_000 });
}

export async function completeIdentityUpload(page: Page) {
  await uploadIdentityDocument(page);

  // Fill identity fields if empty
  const firstNameInput = page.getByPlaceholder('John');
  if ((await firstNameInput.inputValue()) === '') {
    await firstNameInput.fill('Test');
  }
  const lastNameInput = page.getByPlaceholder('Smith');
  if ((await lastNameInput.inputValue()) === '') {
    await lastNameInput.fill('User');
  }
  const dayInput = page.getByPlaceholder('Day');
  if ((await dayInput.inputValue()) === '') {
    await dayInput.fill('15');
  }
  const yearInput = page.getByPlaceholder('Year');
  if ((await yearInput.inputValue()) === '') {
    await yearInput.fill('1990');
  }
  const selects = page.locator('select');
  const birthMonthSelect = selects.first();
  if ((await birthMonthSelect.inputValue()) === '') {
    await birthMonthSelect.selectOption('January');
  }
  const genderSelect = selects.nth(1);
  if ((await genderSelect.inputValue()) === '') {
    await genderSelect.selectOption('male');
  }
  // bAV/private only: the salutation select follows gender and is prefilled
  // from it (male → Herr); pick explicitly if it is still empty.
  if ((await selects.count()) > 2) {
    const salutationSelect = selects.nth(2);
    if ((await salutationSelect.inputValue()) === '') {
      await salutationSelect.selectOption('herr');
    }
  }
  const nationalityInput = page.getByPlaceholder('e.g. Australian');
  if ((await nationalityInput.inputValue()) === '') {
    await nationalityInput.fill('Australian');
  }
  const placeOfBirthInput = page.getByPlaceholder('e.g. Sydney');
  if ((await placeOfBirthInput.inputValue()) === '') {
    await placeOfBirthInput.fill('Sydney');
  }
  await page.getByRole('button', { name: /Continue/i }).click();
}

export async function uploadIdentityDocument(page: Page) {
  await expect(
    page.getByRole('heading', { name: /passport|Upload/i })
  ).toBeVisible({ timeout: 10_000 });

  const fileInput = page.locator('input[type="file"]');
  if (existsSync(TEST_PASSPORT_PATH)) {
    await fileInput.setInputFiles(TEST_PASSPORT_PATH);
  } else {
    await fileInput.setInputFiles({
      name: 'passport.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4\n%EOF'),
    });
  }

  // Wait for OCR processing and confirm phase
  await expect(
    page.getByRole('heading', { name: /Confirm your identity details/i })
  ).toBeVisible({ timeout: 30_000 });
}

export async function completeMembership(page: Page) {
  await expect(
    page.getByRole('heading', { name: 'VBL pension details' })
  ).toBeVisible({ timeout: 5_000 });
  const providerSelect = page.locator('select').first();
  if ((await providerSelect.count()) > 0) {
    await providerSelect.selectOption('VBL');
  }
  await page
    .getByPlaceholder(/VBL insurance number|membership number/i)
    .fill('VBL123456');
  await page.getByRole('button', { name: /Continue/i }).click();
}

export async function completeAddress(page: Page) {
  await expect(
    page.getByRole('heading', { name: 'Your current residential address' })
  ).toBeVisible({ timeout: 5_000 });
  await page.getByPlaceholder('Street and house number').fill('Test St 1');
  await page.getByPlaceholder('Postal code').fill('50667');
  await page.getByPlaceholder('City').fill('Cologne');
  await page.locator('select').first().selectOption('DE');
  await page.getByRole('button', { name: /Continue/i }).click();
}

export async function completeBankDetails(page: Page) {
  await expect(
    page.getByRole('heading', { name: 'Where should the refund be paid?' })
  ).toBeVisible({ timeout: 5_000 });
  await page
    .getByRole('button', { name: /My own EUR \/ SEPA account/i })
    .click();
  await page.getByRole('button', { name: /Continue/i }).click();
  await expect(
    page.getByRole('heading', { name: 'Enter your bank details' })
  ).toBeVisible({ timeout: 5_000 });
  await page.getByPlaceholder(/IBAN/i).fill('DE89370400440532013000');
  // VddB/VddKO and the private bAV route also need the BIC and the bank's
  // name (BankDetails.tsx needsBankNameAndBic); the IBAN above is Commerzbank.
  const bic = page.locator('#bank-bic');
  if (await bic.isVisible()) {
    await bic.fill('COBADEFFXXX');
    await page.getByPlaceholder('e.g. Commerzbank').fill('Commerzbank');
  }
  await page.getByRole('button', { name: /Continue/i }).click();
}

export async function completeSignature(page: Page) {
  await expect(
    page.getByRole('heading', { name: 'Add your signature' })
  ).toBeVisible({ timeout: 5_000 });

  // Draw on the canvas
  const canvas = page.locator('canvas');
  await canvas.waitFor({ state: 'visible' });
  const box = await canvas.boundingBox();
  if (box) {
    await page.mouse.move(box.x + 50, box.y + 50);
    await page.mouse.down();
    await page.mouse.move(box.x + 150, box.y + 80);
    await page.mouse.move(box.x + 200, box.y + 50);
    await page.mouse.up();
  }

  // Public/stage (Figma layout, 2346-11141) and bAV word the box differently.
  await page
    .getByLabel(
      /^I confirm that this is my (legal signature\.|signature and authorize CompanyPension to use it for these purposes\.)$/
    )
    .check();
  await page.getByRole('button', { name: /Continue/i }).click();
}

// Public/stage get-started flow: Review is no longer the terminal submit step.
// The order is now Review → Confirm → Signature (Signature terminal), so the
// review screen's primary button advances to the Confirm step via
// ReviewSubmit's onContinue mode ("Continue to confirmation") instead of
// submitting the claim here.
export async function completeReview(
  page: Page,
  variant: 'default' | 'calculator' = 'default'
) {
  const isCalculator = variant === 'calculator';
  await expect(
    page.getByRole('heading', {
      name: 'Review your refund request',
    })
  ).toBeVisible({ timeout: 10_000 });
  await page
    .getByRole('button', {
      name: isCalculator
        ? 'Continue to declarations'
        : /Continue to confirmation/i,
    })
    .click();
}

// Public/stage Confirm step (between Review and Signature). Section 1's four
// answers already default to "No"; the only action needed to enable the CTA is
// checking all eight declaration + authorization checkboxes — the only
// checkboxes on the page (Section 1 uses Yes/No buttons, not checkboxes; the
// German-wording control is an expandable button). Advances to the terminal
// Signature step via "Continue to signature".
export async function completeConfirmStep(page: Page) {
  await expect(
    page.getByRole('heading', { name: 'Confirm your refund information' })
  ).toBeVisible({ timeout: 10_000 });

  const checkboxes = page.getByRole('checkbox');
  const count = await checkboxes.count();
  for (let i = 0; i < count; i++) {
    await checkboxes.nth(i).check();
  }

  await page.getByRole('button', { name: /Continue to signature/i }).click();
}

// ============================================================
// Date Helpers (for stage waiting period tests)
// ============================================================

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** Returns { month, year } for N months ago from today */
export function monthsAgo(n: number): { month: string; year: string } {
  const now = new Date();
  const target = new Date(now.getFullYear(), now.getMonth() - n, 1);
  return {
    month: MONTH_NAMES[target.getMonth()],
    year: target.getFullYear().toString(),
  };
}
