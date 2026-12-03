import { cluster, vpc } from '../network';
import { postgres } from '../database';
import { bucket } from '../storage';
import { email } from '../email';

// Migration runner token. Gates POST /api/migrations/run, which CI/CD
// invokes after each staging deploy. Set per-stage via:
//   AWS_PROFILE=atlaes npx sst secret set AdminMigrationToken <value> --stage <stage>
const adminMigrationToken = new sst.Secret('AdminMigrationToken');
const mistralApiKey = new sst.Secret('MistralApiKey');

// Lettershop (onlinebrief24.de) REST API credentials for claim mailing.
// Generated in the Kundencenter under Einstellungen > API Zugang, then set
// per-stage:
//   AWS_PROFILE=atlaes npx sst secret set LettershopApiKey <value> --stage <stage>
//   AWS_PROFILE=atlaes npx sst secret set LettershopApiSecret <value> --stage <stage>
const lettershopApiKey = new sst.Secret('LettershopApiKey');
const lettershopApiSecret = new sst.Secret('LettershopApiSecret');

// Retained on staging so the secret resource (and its SSM value) survives
// the move off SFTP. Unused by the backend, so production never gets it
// (a missing SST secret would fail the deploy).
const lettershopSftpPassword =
  $app.stage === 'production'
    ? undefined
    : new sst.Secret('LettershopSftpPassword');

const isProduction = $app.stage === 'production';

/**
 * Secrets the deploy workflow passes from GitHub secrets
 * (.github/workflows/deploy-staging.yml). A missing or short value fails
 * the deploy here instead of shipping a backend with a weak or empty key.
 */
function requireEnvSecret(name: string, minLength: number): string {
  const value = process.env[name]?.trim() ?? '';
  if (value.length < minLength) {
    throw new Error(
      `${name} must be set (>= ${minLength} characters) to deploy stage "${$app.stage}". ` +
        'Add it as a GitHub secret and pass it in the deploy workflow env.'
    );
  }
  return value;
}

// Signs sessions and magic links. Rotating it signs every user out.
const jwtSecret = requireEnvSecret('JWT_SECRET', 32);

// Encrypts law-firm 2FA secrets (AES-256-GCM, 32 bytes as 64 hex chars or
// base64). Required so no enrolment falls back to a key derived from
// JWT_SECRET, which would break on the next JWT_SECRET rotation.
const totpEncryptionKey = requireEnvSecret('TOTP_ENCRYPTION_KEY', 44);

// Stripe: a live key on a non-production stage would charge real cards; a
// test key in production would accept none. Empty = payments disabled
// (services/payment.ts answers with a clear configuration error).
const stripeSecretKey = process.env.STRIPE_SECRET_KEY?.trim() ?? '';
if ($app.stage === 'production' && stripeSecretKey.startsWith('sk_test_')) {
  throw new Error('STRIPE_SECRET_KEY is a test key; production needs sk_live_');
}
if ($app.stage !== 'production' && stripeSecretKey.startsWith('sk_live_')) {
  throw new Error(
    `STRIPE_SECRET_KEY is a live key; stage "${$app.stage}" must use sk_test_`
  );
}

// Lettershop: 'live' prints, posts and bills every claim letter; 'test'
// parks orders in the vendor's cart (reviewable, auto-deleted after 7 days,
// never printed or billed); 'off' sends nothing. Set per stage with
// LETTERSHOP_MODE (GitHub variable). Default 'test' everywhere, production
// included, until real sends are intended; only production may go live.
const LETTERSHOP_MODES = ['test', 'live', 'off'] as const;
type LettershopMode = (typeof LETTERSHOP_MODES)[number];
function lettershopMode(): LettershopMode {
  const raw = (process.env.LETTERSHOP_MODE?.trim() || 'test') as LettershopMode;
  if (!LETTERSHOP_MODES.includes(raw)) {
    throw new Error(
      `LETTERSHOP_MODE must be one of ${LETTERSHOP_MODES.join(', ')} (got "${raw}")`
    );
  }
  if (raw === 'live' && $app.stage !== 'production') {
    throw new Error(
      `LETTERSHOP_MODE "live" would print and bill real letters; stage "${$app.stage}" must use test or off`
    );
  }
  return raw;
}

export const backend = new sst.aws.Service('AtlaesBackend', {
  cluster,
  image: {
    context: 'packages/functions',
    dockerfile: 'Dockerfile',
  },
  link: [
    postgres,
    bucket,
    email,
    adminMigrationToken,
    mistralApiKey,
    lettershopApiKey,
    lettershopApiSecret,
    ...(lettershopSftpPassword ? [lettershopSftpPassword] : []),
  ],
  environment: {
    FRONTEND_URL:
      $app.stage === 'production'
        ? 'https://vbl.atlaes.de'
        : 'https://staging.vbl.atlaes.de',
    // Admin app origin; magic links for admin and law-firm users open here.
    ADMIN_URL:
      $app.stage === 'production'
        ? 'https://admin.atlaes.de'
        : 'https://staging.admin.atlaes.de',
    // Ops mailbox for law-firm portal activity (uploads, case events).
    // Unset = notices are logged only.
    GPR_FRONTEND_URL: process.env.GPR_FRONTEND_URL ?? '',
    OPS_NOTIFICATION_EMAIL: process.env.OPS_NOTIFICATION_EMAIL ?? '',
    // Public origin of this API (blog image URLs); the container only sees
    // the load balancer's internal address otherwise.
    PUBLIC_API_URL: isProduction
      ? 'https://api.atlaes.de'
      : 'https://staging.api.atlaes.de',
    JWT_SECRET: jwtSecret,
    NODE_ENV: 'production',
    // Both companypension.de and atlaes.de are verified SES identities in
    // the staging account; the brand address is the sender.
    SES_FROM_EMAIL: 'noreply@companypension.de',
    STRIPE_SECRET_KEY: stripeSecretKey,
    STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET ?? '',
    TOTP_ENCRYPTION_KEY: totpEncryptionKey,
    // The previous JWT_SECRET, only while 2FA secrets enrolled under it
    // (ciphertext kid "jwt") still exist; see services/totp/secret-box.ts.
    TOTP_LEGACY_JWT_SECRET: process.env.TOTP_LEGACY_JWT_SECRET ?? '',
    // Lexoffice invoicing for payouts. GitHub environment secret; unset =
    // no-op provider (invoices stay pending).
    LEXOFFICE_API_KEY: process.env.LEXOFFICE_API_KEY ?? '',
    ADMIN_MIGRATION_TOKEN: adminMigrationToken.value,
    MISTRAL_API_KEY: mistralApiKey.value,
    MISTRAL_OCR_MODEL: process.env.MISTRAL_OCR_MODEL ?? 'mistral-ocr-latest',
    // Model for the field-extraction chat call after OCR. Mistral stopped
    // accepting mistral-large-latest on 13 Nov 2026; services/mistral-chat.ts
    // still falls back to other models if this one is rejected.
    MISTRAL_EXTRACTION_MODEL:
      process.env.MISTRAL_EXTRACTION_MODEL ?? 'mistral-medium-latest',
    // Lettershop claim mailing; mode per stage, see lettershopMode().
    LETTERSHOP_API_KEY: lettershopApiKey.value,
    LETTERSHOP_API_SECRET: lettershopApiSecret.value,
    LETTERSHOP_MODE: lettershopMode(),
    // Lead capture (POST /api/leads): guide PDFs as S3 keys or https URLs,
    // team notice mailbox. Unset = page link / log only.
    LEADS_V0900_GUIDE_URL: process.env.LEADS_V0900_GUIDE_URL ?? '',
    LEADS_WEGZUG_GUIDE_URL: process.env.LEADS_WEGZUG_GUIDE_URL ?? '',
    LEADS_NOTIFY_EMAIL: process.env.LEADS_NOTIFY_EMAIL ?? '',
    // Staging-only e2e test login (packages/functions/src/utils/e2e.ts):
    // the Playwright suite sends E2E_LOGIN_SECRET as X-E2E-Secret to get
    // magic links for @e2e.test addresses and to clean up after itself.
    // Empty = off; the backend also refuses it whenever APP_STAGE is
    // 'production', so production never carries a secret.
    APP_STAGE: $app.stage,
    E2E_LOGIN_SECRET:
      $app.stage === 'production' ? '' : (process.env.E2E_LOGIN_SECRET ?? ''),
  },
  loadBalancer: {
    domain:
      $app.stage === 'production' ? 'api.atlaes.de' : 'staging.api.atlaes.de',
    ports: [
      { listen: '80/http', forward: '3001/http' },
      { listen: '443/https', forward: '3001/http' },
    ],
  },
});

// Daily waiting-period reminders (gpr.leads with reminder opt-in): guide
// leads get one e-mail on the 1st of month +23 after the last contribution
// month, VBL "remind me" leads one on the day their refund can start, each
// once per lead. 06:00 UTC = 07:00/08:00 Berlin.
export const leadsReminderCron = new sst.aws.Cron('LeadsReminderCron', {
  schedule: 'cron(0 6 * * ? *)',
  function: {
    handler: 'packages/functions/src/leads-cron.handler.handler',
    runtime: 'nodejs20.x',
    timeout: '5 minutes',
    memory: '512 MB',
    vpc,
    link: [postgres, email],
    environment: {
      // Stage-dependent defaults (e.g. the Trustpilot BCC in ops-settings)
      // read APP_STAGE; without it a cron falls back to non-production.
      APP_STAGE: $app.stage,
      NODE_ENV: 'production',
      SES_FROM_EMAIL: 'noreply@companypension.de',
      LEADS_NOTIFY_EMAIL: process.env.LEADS_NOTIFY_EMAIL ?? '',
      // The VBL reminder e-mail links to the app and its logo.
      FRONTEND_URL:
        $app.stage === 'production'
          ? 'https://vbl.atlaes.de'
          : 'https://staging.vbl.atlaes.de',
    },
  },
});

// Daily client-update engine run (Rules for Karl): drafts the scheduled
// client update ≥ 1 working day before the promised date, opens the
// senior review at + 6 months, keeps the office action current and mails
// ops the warnings (update overdue, office action overdue, posting date
// unconfirmed, funds before decision). 06:30 UTC, after the leads cron.
export const clientUpdatesCron = new sst.aws.Cron('ClientUpdatesCron', {
  schedule: 'cron(30 6 * * ? *)',
  function: {
    handler: 'packages/functions/src/client-updates-cron.handler.handler',
    runtime: 'nodejs20.x',
    timeout: '5 minutes',
    memory: '512 MB',
    vpc,
    link: [postgres, bucket, email],
    environment: {
      // Stage-dependent defaults (e.g. the Trustpilot BCC in ops-settings)
      // read APP_STAGE; without it a cron falls back to non-production.
      APP_STAGE: $app.stage,
      NODE_ENV: 'production',
      SES_FROM_EMAIL: 'noreply@companypension.de',
      OPS_NOTIFICATION_EMAIL: process.env.OPS_NOTIFICATION_EMAIL ?? '',
      GPR_FRONTEND_URL: process.env.GPR_FRONTEND_URL ?? '',
      ADMIN_URL:
        $app.stage === 'production'
          ? 'https://admin.atlaes.de'
          : 'https://staging.admin.atlaes.de',
    },
  },
});

// Daily escrow payout e-mail engine (E1–E5, reminders, payout tasks).
// 07:00 UTC = 08:00/09:00 Berlin, a client-friendly send time.
export const payoutEmailsCron = new sst.aws.Cron('PayoutEmailsCron', {
  schedule: 'cron(0 7 * * ? *)',
  function: {
    handler: 'packages/functions/src/payout-emails-cron.handler.handler',
    runtime: 'nodejs20.x',
    timeout: '5 minutes',
    memory: '512 MB',
    vpc,
    link: [postgres, bucket, email],
    environment: {
      // Stage-dependent defaults (e.g. the Trustpilot BCC in ops-settings)
      // read APP_STAGE; without it a cron falls back to non-production.
      APP_STAGE: $app.stage,
      NODE_ENV: 'production',
      SES_FROM_EMAIL: 'noreply@companypension.de',
      OPS_NOTIFICATION_EMAIL: process.env.OPS_NOTIFICATION_EMAIL ?? '',
      GPR_FRONTEND_URL: process.env.GPR_FRONTEND_URL ?? '',
      ADMIN_URL:
        $app.stage === 'production'
          ? 'https://admin.atlaes.de'
          : 'https://staging.admin.atlaes.de',
    },
  },
});
