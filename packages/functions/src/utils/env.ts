import { z } from 'zod';
import { config } from 'dotenv';
import { Resource } from 'sst';

// Only load .env file in non-test environments
// Tests set their own environment variables before importing modules
if (process.env.NODE_ENV !== 'test') {
  config({ path: '../../.env' });
}

// Name of the Postgres resource linked in resources/database/index.ts.
const DATABASE_LINK_NAME = 'AtlaesDatabase';

/**
 * Build DATABASE_URL from the linked SST Postgres resource, falling back to a
 * plain env var for local development.
 *
 * SST delivers links differently depending on the compute type:
 *   - `sst.aws.Service` (the Fargate backend) receives `SST_RESOURCE_*` env vars.
 *   - `sst.aws.Function` (Lambda, e.g. the Stripe webhook) receives an
 *     AES-encrypted `resource.enc` bundle, referenced by `SST_KEY_FILE`/`SST_KEY`,
 *     and gets no `SST_RESOURCE_<name>` variable at all.
 *
 * `Resource` from the `sst` package reads both, so never hand-parse
 * `SST_RESOURCE_AtlaesDatabase`: that path works on Fargate but silently
 * degrades to the localhost fallback on Lambda, which cannot reach RDS.
 */
function getDatabaseUrl(): string {
  // `Resource` is a Proxy that throws for names that aren't linked, so probe
  // with `in` instead of a truthiness check.
  if (DATABASE_LINK_NAME in Resource) {
    const dbResource = Resource[DATABASE_LINK_NAME];
    console.log('Using SST database resource for connection');
    return `postgresql://${dbResource.username}:${dbResource.password}@${dbResource.host}:${dbResource.port}/${dbResource.database}`;
  }

  // Fallback to DATABASE_URL env var or default
  const fallback =
    process.env.DATABASE_URL ||
    'postgresql://vbl_user:vbl_password@localhost:5432/vbl_development';
  console.log('Using DATABASE_URL from environment or default');
  return fallback;
}

// An empty string (how SST passes an unset `process.env.X ?? ''`) means unset.
const emptyToUndefined = (value: unknown) => (value === '' ? undefined : value);

/**
 * Staging-only e2e test login (see utils/e2e.ts). Both optional: with either
 * missing, or with APP_STAGE = 'production', every e2e path is off.
 * Exported so the rules can be unit-tested without re-importing this module.
 */
export const e2eEnvSchema = z.object({
  // The SST stage the backend runs in ($app.stage). Unset = e2e off.
  APP_STAGE: z.preprocess(emptyToUndefined, z.string().optional()),
  // Shared secret the Playwright suite sends as X-E2E-Secret.
  E2E_LOGIN_SECRET: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .min(32, 'E2E_LOGIN_SECRET must be at least 32 characters')
      .optional()
  ),
});

// Local-development default only; the production guard below refuses it.
const DEV_JWT_SECRET = 'your-super-secret-jwt-key-change-this-in-production';

const baseEnvSchema = z.object({
  DATABASE_URL: z.preprocess(() => getDatabaseUrl(), z.string()),
  REDIS_URL: z.string().optional().default('redis://localhost:6379'),
  JWT_SECRET: z.string().min(32).default(DEV_JWT_SECRET),
  NODE_ENV: z
    .enum(['development', 'production', 'test'])
    .default('development'),
  PORT: z.string().transform(Number).default('3001'),
  // Google OAuth
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  // Apple Sign-In
  APPLE_CLIENT_ID: z.string().optional(), // Service ID (e.g., com.yourapp.auth)
  APPLE_TEAM_ID: z.string().optional(), // Your Apple Team ID
  APPLE_KEY_ID: z.string().optional(), // Key ID from Apple Developer Console
  APPLE_PRIVATE_KEY: z.string().optional(), // Private key contents (PEM format)
  // Frontend URL for OAuth callbacks and magic links
  FRONTEND_URL: z.string().optional().default('http://localhost:3000'),
  // Admin app origin: magic links for admin and law-firm users point here.
  ADMIN_URL: z.string().optional().default('http://localhost:3003'),
  // Public origin of this API (blog image URLs). Unset = the request origin.
  PUBLIC_API_URL: z.string().optional(),
  // Production only (resources/services): the browser origins the API
  // answers (utils/allowed-origins.ts) and the brand of every sign-in mail.
  APP_ORIGINS: z.string().optional(),
  MAIL_BRAND: z.preprocess(
    emptyToUndefined,
    z.enum(['gpr', 'companypension']).optional()
  ),
  // Ops mailbox for law-firm activity (uploads, case events). Unset = log only.
  OPS_NOTIFICATION_EMAIL: z.string().optional(),
  // SES email
  SES_FROM_EMAIL: z.string().optional().default('noreply@companypension.de'),
  SES_REGION: z.string().optional().default('eu-central-1'),
  // Stripe
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  // Mistral OCR / extraction
  MISTRAL_API_KEY: z.string().optional(),
  MISTRAL_OCR_MODEL: z.string().optional().default('mistral-ocr-latest'),
  MISTRAL_EXTRACTION_MODEL: z
    .string()
    .optional()
    .default('mistral-large-latest'),
  // Admin token gating the /api/migrations/run endpoint.
  // CI/CD posts this header after each staging deploy. Rotates via SST secret.
  // Local dev keeps a known default; production requires a real value (guarded below).
  ADMIN_MIGRATION_TOKEN: z
    .string()
    .min(32)
    .default('dev-migration-token-not-for-production-use-only'),
  // Lettershop (onlinebrief24.de) REST API delivery. The API-Key/Secret pair
  // is generated in the Kundencenter under Einstellungen > API Zugang.
  LETTERSHOP_API_BASE_URL: z
    .string()
    .url()
    .default('https://api.onlinebrief24.de/v1'),
  LETTERSHOP_API_KEY: z.string().optional(),
  LETTERSHOP_API_SECRET: z.string().optional(),
  // Sent as auth.mode on every request: 'test' parks the order in the
  // vendor's shopping cart (reviewable, auto-deleted after 7 days, never
  // printed or billed), 'live' processes it directly. 'off' is ours, not
  // theirs — it skips the call entirely.
  LETTERSHOP_MODE: z.enum(['test', 'live', 'off']).default('test'),
  // Lead capture (POST /api/leads) and the waiting-period reminder cron.
  // Guide locations: an https URL is linked as-is; anything else is treated
  // as an S3 key in the platform bucket and presigned. Unset = the delivery
  // e-mail links the guide's web page instead.
  LEADS_V0900_GUIDE_URL: z.string().optional(),
  LEADS_WEGZUG_GUIDE_URL: z.string().optional(),
  // Team notice mailbox (was NOTIFY_EMAIL in the Apps Script). Unset = the
  // notice is logged only.
  LEADS_NOTIFY_EMAIL: z.string().optional(),
  // Sender identity for lead mail. LEADS_FROM_EMAIL must be a verified SES
  // identity; it falls back to SES_FROM_EMAIL.
  LEADS_FROM_EMAIL: z.string().optional(),
  LEADS_SENDER_NAME: z
    .string()
    .optional()
    .default('Johannes Kühn | Germany Pension Refund'),
  LEADS_REPLY_TO: z
    .string()
    .optional()
    .default('refund@germanypensionrefund.com'),
  LEADS_SITE_URL: z
    .string()
    .optional()
    .default('https://www.germanypensionrefund.com'),
  // Optional public URL of the signature photo shown in the widget welcome
  // e-mail (was an inline Drive image). Unset = no photo.
  LEADS_SIGNATURE_PHOTO_URL: z.string().optional(),
});

const envSchema = baseEnvSchema.merge(e2eEnvSchema);

export const env = envSchema.parse(process.env);

/**
 * Hard guard: refuse to boot the backend in production with the dev default
 * token. Prevents an accidental staging/prod deploy from shipping a
 * publicly-known migration token.
 *
 * Deliberately a function called from the Hono entrypoint rather than a
 * module-scope side effect. `env.ts` is imported transitively by Lambda
 * entrypoints (stripe-webhook -> PaymentService -> utils/db -> utils/env)
 * which run with NODE_ENV=production but are never linked to the
 * AdminMigrationToken secret — only the backend serves /api/migrations/run.
 * Throwing at import time killed those functions during init, before their
 * handler ever ran.
 */
export function assertMigrationTokenConfigured(): void {
  if (
    env.NODE_ENV === 'production' &&
    env.ADMIN_MIGRATION_TOKEN ===
      'dev-migration-token-not-for-production-use-only'
  ) {
    throw new Error(
      'ADMIN_MIGRATION_TOKEN must be set to a real secret in production (>=32 chars). ' +
        'Set it via: AWS_PROFILE=atlaes npx sst secret set AdminMigrationToken <value> --stage <stage>'
    );
  }
}

/**
 * Same guard for the signing key: a production backend must never sign
 * sessions and magic links with the dev default. Deployed stages get
 * JWT_SECRET from the JWT_SECRET GitHub secret (resources/services/index.ts
 * fails the deploy when it is missing). Also only called from the Hono
 * entrypoint, for the reason given above.
 */
export function assertJwtSecretConfigured(): void {
  if (env.NODE_ENV === 'production' && env.JWT_SECRET === DEV_JWT_SECRET) {
    throw new Error(
      'JWT_SECRET must be set to a real secret in production (>=32 chars). ' +
        'Set the JWT_SECRET GitHub secret; the deploy workflow passes it to the backend.'
    );
  }
}

export type Env = z.infer<typeof envSchema>;

/**
 * Get JWT secret dynamically.
 * In test environments, this reads from process.env to support runtime changes.
 * In production, uses the cached env value for performance.
 */
export function getJwtSecret(): string {
  if (process.env.NODE_ENV === 'test') {
    return process.env.JWT_SECRET || env.JWT_SECRET;
  }
  return env.JWT_SECRET;
}
