# Production environment — inventory and setup checklist (2026-12-02)

Read from `origin/staging` 9c3ab33. GitHub secret/variable **names** were read with `gh`; no values were read. Values held only in GitHub or the CI AWS account can't be determined from the repo.

## 0. Blockers found (verified in code)

1. **Crons can't reach the internet.**
   - `resources/network/index.ts:1` is `new sst.aws.Vpc('AtlaesVpc')` with no `nat`, and the SST default is no NAT.
   - The three crons run inside the VPC (`resources/services/index.ts:148-228`, `vpc`) and call SES, so their mail calls time out.
   - The Fargate backend is fine: it runs in a public subnet with a public IP.
   - **Check the staging CloudWatch logs for LeadsReminderCron, ClientUpdatesCron and PayoutEmailsCron.**
2. **Three mail senders never send from a Lambda.** These files detect SES only via `process.env.SST_RESOURCE_AtlaesEmail`, which SST does not set for Functions:
   - `services/payout-emails/send.ts:17`
   - `services/client-updates/emails/send.ts:15`
   - `services/gpr-payout/email-templates/send.ts:16`
   - `utils/s3.ts:12-22` has the same flaw for the bucket.

   Fix: fall back to `Resource`, as `services/email.ts:25-32` already does.
3. **The Stripe EventBridge source is a hardcoded test ID**, `aws.partner/stripe.com/ed_test_…` (`resources/events/index.ts:4-5`). It needs to be set per stage.
4. **Lettershop is hardcoded to `LETTERSHOP_MODE: 'test'`** (`resources/services/index.ts:119`). Production letters would never be printed.
5. **The backend is deployed only on staging.** `sst.config.ts:31` gates network, database, storage, email, services and events behind `$app.stage === "staging"`.
6. **No production workflow.** Only `deploy-staging.yml` and `e2e-staging.yml` exist.
7. **Same-account collision.** If production goes into the CI account, `resources/email` would recreate the `atlaes.de` SES identity, DKIM and `_dmarc` records that staging already owns.
8. **The RDS database would be deleted on removal.** Defaults are `skipFinalSnapshot: true`, no `deletionProtection`, t4g.micro, single-AZ, 7-day backups. `removal`/`protect` are commented out in `sst.config.ts:8-9`.
9. **Leftover `production` state** exists in both accounts: an abandoned deploy in the CI account, and an old state in the local Kushii account. There is also an old CloudFront distribution, `E26SKQNXBRBXKC` (`scripts/cleanup-cloudfront.sh:4`).
10. **Dead Stripe keys in the repo.** `resources/web/index.ts:24-25,63-64` contain `sk_test`/`pk_test`. No app reads them. Delete them and roll the test key.

## 1. Environment variables and secrets

Legend:
- **HC**: hardcoded in `resources/`
- **GH-ES**: GitHub `staging` environment secret
- **GH-RS**: repo secret
- **GH-EV**: `staging` environment variable
- **SST-S**: `sst secret`
- **LINK**: SST resource link
- **DEF**: code default

GitHub today:
- Repo secrets: `ADMIN_MIGRATION_TOKEN`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `MINDEE_API`.
- `staging` secrets: `E2E_LOGIN_SECRET`, `JWT_SECRET`, `MISTRAL_API_KEY`, `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`, `STRIPE_SECRET_KEY`, `TOTP_ENCRYPTION_KEY`.
- `staging` variables: `GPR_FRONTEND_URL`, `LEADS_NOTIFY_EMAIL`, `OPS_NOTIFICATION_EMAIL`.
- Referenced in `deploy-staging.yml` but **not set**: `STRIPE_WEBHOOK_SECRET`, `LEXOFFICE_API_KEY`, `TOTP_LEGACY_JWT_SECRET`, `LEADS_V0900_GUIDE_URL`, `LEADS_WEGZUG_GUIDE_URL`.

### Backend (Fargate `AtlaesBackend`, schema in `packages/functions/src/utils/env.ts`)

| Name | Staging source | Production |
|---|---|---|
| `DATABASE_URL` | LINK | automatic from production RDS |
| `JWT_SECRET` | GH-ES | **new** random value, ≥ 32 chars |
| `TOTP_ENCRYPTION_KEY` | GH-ES | **new** `openssl rand -hex 32`; back it up offline (losing it breaks every 2FA enrolment) |
| `TOTP_LEGACY_JWT_SECRET` | not set | leave unset |
| `ADMIN_MIGRATION_TOKEN` | SST-S `AdminMigrationToken` + GH-RS | **new** value, in both the production SST secret and a production-env GitHub secret |
| `NODE_ENV` / `APP_STAGE` | HC | automatic (`production`) |
| `E2E_LOGIN_SECRET` | GH-ES | **must stay empty**; never create it in production |
| `FRONTEND_URL` | HC | `https://vbl.atlaes.de` today; decide whether `companypension.de` is the VBL domain |
| `ADMIN_URL` | HC | `https://admin.atlaes.de` |
| `GPR_FRONTEND_URL` | GH-EV | production GPR origin; required (otherwise GPR mails link to the VBL app) |
| `PUBLIC_API_URL` | not set | `https://api.atlaes.de` (needs a passthrough) |
| `OPS_NOTIFICATION_EMAIL`, `LEADS_NOTIFY_EMAIL` | GH-EV | company mailboxes (the staging values include personal Gmail addresses) |
| `SES_FROM_EMAIL` | HC (`noreply@companypension.de`) | must be verified in production SES |
| `SES_REGION` | DEF `eu-central-1` | same |
| `LEADS_FROM_EMAIL` | not passed | optional, once `germanypensionrefund.com` is verified |
| `LEADS_SENDER_NAME`, `LEADS_REPLY_TO`, `LEADS_SITE_URL`, `LEADS_SIGNATURE_PHOTO_URL` | DEF | confirm the defaults |
| `LEADS_V0900_GUIDE_URL`, `LEADS_WEGZUG_GUIDE_URL` | not set | upload the PDFs to the production bucket, then set |
| `STRIPE_SECRET_KEY` | GH-ES (`sk_test`) | `sk_live_…` (a deploy guard blocks `sk_test` in production) |
| `STRIPE_WEBHOOK_SECRET` | not set | live `whsec_…`, only if the HTTP webhook is used |
| `MISTRAL_API_KEY` | SST-S `MistralApiKey` | production key as an SST secret |
| `MISTRAL_OCR_MODEL` / `MISTRAL_EXTRACTION_MODEL` | DEF / workflow literal `mistral-medium-latest` | same |
| `LETTERSHOP_API_KEY`, `LETTERSHOP_API_SECRET` | SST-S | production onlinebrief24 credentials |
| `LettershopSftpPassword` (SST secret) | SST-S, unused | the deploy fails if empty: set a dummy or remove it |
| `LETTERSHOP_MODE` | HC `test` | `live` in production (code change) |
| `LEXOFFICE_API_KEY` | not set | production Lexware key (creates **real invoices**) |
| `INVOICE_TAX_RATE_PERCENT`, `INVOICE_AMOUNT_BASIS`, `INVOICE_*_NAME` | DEF ("placeholders to confirm") | confirm with the client |
| `PAYOUT_FEE_RATE`, `PAYOUT_FEE_CAP_EUR`, `PAYOUT_LAW_FIRM_FEE_EUR`, `PAYOUT_DEREGISTRATION_SURCHARGE_EUR` | DEF | confirm |
| `ATLAES_IBAN`/`_ACCOUNT_HOLDER`/`_BIC`/`_BANK` | not set | set in admin Settings, not in env |
| `LAW_FIRM_IBAN`/`_BIC`/`_BANK`, `LAW_FIRM_DAILY_TRANSFER_LIMIT_EUR` | DEF (Vividius, 50000) | confirm |
| `PORTAL_TOTP_ISSUER`, `PORTAL_MFA_MAX_AGE_HOURS`, `PORTAL_TRUSTED_PROXY_HOPS` | DEF | keep; set hops to 2 if a CDN or WAF goes in front |
| `GOOGLE_CLIENT_ID`/`SECRET`, `APPLE_*` | not set | only if social sign-in is wanted (needs passthroughs) |
| `REDIS_URL` | — | unused |

### Crons and Lambdas
- `LeadsReminderCron` runs daily at 06:00 UTC and mails real leads.
- `ClientUpdatesCron` runs daily at 06:30 UTC: client-update drafts, ops warnings, and the law-firm overdue check.
- `PayoutEmailsCron` runs daily at 07:00 UTC: E1–E5 client mails, with the Trustpilot BCC in production.
- The crons only get `APP_STAGE`, `NODE_ENV`, `SES_FROM_EMAIL`, notify emails, `FRONTEND_URL`/`GPR_FRONTEND_URL`/`ADMIN_URL` and their links.
- `StripeWebhookHandler` gets the postgres link and `NODE_ENV`.

### Frontends (`resources/web/index.ts`)
| App | Name | Production |
|---|---|---|
| vbl, admin | `NEXT_PUBLIC_API_URL` | `https://api.atlaes.de` (already set) |
| vbl, gpr | `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` | restrict referrers to the production origins; keep the same Cloud project (legacy Places widget) |
| vbl, gpr | `NEXT_PUBLIC_GOOGLE_CLIENT_ID` | only with Google sign-in |
| gpr | `NEXT_PUBLIC_APPLE_CLIENT_ID` | optional |
| vbl | `NEXT_PUBLIC_SITE_URL` | defaults to `https://companypension.de` |
| gpr | `NEXT_PUBLIC_SITE_URL` | not read; canonical is hardcoded to `www.germanypensionrefund.com` |
| admin | `NEXT_PUBLIC_PORTAL_FIRM_NAME` | optional |
| vbl, admin | `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY` | not read: delete |

Workflow only:
- `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`: use production-scoped values, or an OIDC role.
- `MINDEE_API`: unused, so drop it.

Locally, `sst.config.ts` loads `.env`, so deploy production from CI only.

## 2. External services

- **Stripe (live)**:
  - Events handled: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`.
  - EventBridge path:
    1. Create a live event destination for the production AWS account in `eu-central-1`.
    2. Associate the live partner source (`ed_…`, without `test_`) **before** deploying.
    3. Make the source name per stage in code.
  - Optional HTTP path: `https://api.atlaes.de/api/payments/webhook` + `STRIPE_WEBHOOK_SECRET`.
  - Also: activate the live account, enable payment methods (SEPA if wanted), and set the statement descriptor. The €199 deposit returns to `${FRONTEND_URL}/get-started`.
- **SES**:
  - Verify `companypension.de` (and optionally `germanypensionrefund.com`) with DKIM, SPF and DMARC.
  - Production access already exists in the CI account; a new account needs it requested.
  - In the same account, reuse the existing `atlaes.de` identity.
  - Consider bounce and complaint notifications.
- **DNS**:
  - SST domains assume Route 53 zones in the deploying account. The `atlaes.de` zone is likely in the CI account.
  - Production hosts: `api.`, `vbl.`, `gpr.`, `admin.atlaes.de` and the apex `atlaes.de`. Add a `www.atlaes.de` redirect.
  - Decide the brand domains: GPR on `www.`/`de.germanypensionrefund.com`, as the code's canonical tags assume, and VBL on `companypension.de`.
  - Old CloudFront aliases will block creation.
- **Google OAuth** (only if enabled):
  - Redirect URI: `${FRONTEND_URL}/auth/google/callback`.
  - Add JS origins for every app.
- **Other API keys**: Mistral, Lettershop, Lexware, and Maps referrer restrictions.
- **S3**:
  - Set `cors: false`. The default allows all origins; only presigned GETs are used.
  - Turn on `versioning: true`.
  - Upload the guide PDFs.
- **RDS**:
  - Use `transform.instance`: `deletionProtection: true`, `skipFinalSnapshot: false` + `finalSnapshotIdentifier`, and backups of 14–35 days.
  - Consider t4g.small and multi-AZ.
  - One-off database scripts need a temporary bastion and `sst tunnel`.
- **Side effects in production**: crons mail real people, Lettershop live prints and bills, Lexware creates invoices, and Stripe charges real money. Switch off the old Apps Script before importing legacy leads. Clear the Trustpilot BCC before taking a test case to E5.

## 3. Code changes before the first production deploy

1. `sst.config.ts:31`: deploy the backend on `staging || production`.
2. Restore `removal: production ? 'retain' : 'remove'` and `protect: production`, and add the RDS `transform`.
3. VPC: add `nat: 'ec2'` (cheap fck-nat) or `'managed'`.
4. Make SES and S3 detection in Lambdas fall back to `Resource`.
5. Make the Stripe EventBridge source per stage; delete the Stripe keys from `resources/web`.
6. Make `LETTERSHOP_MODE` stage-driven; handle the unused `LettershopSftpPassword`.
7. Reuse the existing SES identity when deploying into the same account.
8. New passthroughs: `PUBLIC_API_URL`, and optionally `LEADS_FROM_EMAIL`, `GOOGLE_*`, `INVOICE_*`, `PAYOUT_*`.
9. Per-stage CORS and magic-link origins (production currently allows localhost and staging.*).
10. Auto-admin domains: `@atlaes.de` and `@alibuas.com` become admin in production. Keep `alibuas.com`?
11. Apply the domain decisions to `resources/web` and `FRONTEND_URL`/`GPR_FRONTEND_URL`.
12. Optional: size the Fargate service up from 0.25 vCPU / 0.5 GB for OCR and PDF work.
13. Add `.github/workflows/deploy-production.yml`, copied from staging:
    - **Trigger:** `workflow_dispatch` or a `production` branch, with `environment: production` and required reviewers.
    - **Secrets:** pass the production ones, plus `SST_SECRET_<Name>` for the SST secrets.
    - **Never pass:** `E2E_LOGIN_SECRET`, `TOTP_LEGACY_JWT_SECRET`, `MINDEE_API`.
    - **Migrations:** run the migration step against `https://api.atlaes.de/api/migrations/run`.
14. Migrations: the database must reach `0039_gpr_eligibility_leads` (37 journal entries; `0010` seeds Vividius).
15. Admin bootstrap:
    1. Request a magic link at `admin.atlaes.de` with an `@atlaes.de` address.
    2. Enrol TOTP.
    3. Set the payout account and ops defaults.
    4. Invite law-firm members.

## 4. Ordered checklist

1. **Decide**:
   - same AWS account as staging, or a separate one
   - the final domains
   - social sign-in
   - the Lettershop live date
   - auto-admin domains
   - fee and invoice values
2. **Clean up** leftover production state and CloudFront aliases. Never run `sst deploy --stage production` locally.
3. **DNS**: put Route 53 zones in, or delegate them to, the deploying account.
4. **SES**: verify domains and confirm production access.
5. **Stripe live**: activate the account, set up EventBridge (or the webhook), and enable payment methods.
6. **Keys**: Mistral, Lettershop, Lexware, Maps referrers, OAuth.
7. **Code PR** for section 3, items 1–12. Test on staging first, and recheck the cron mail.
8. **GitHub**: create the `production` environment, its secrets and variables (with new JWT, TOTP and migration tokens), and the workflow.
9. **First deploy**: the migration step must report `0039_gpr_eligibility_leads`.
10. **Bucket**: upload the guide PDFs, set the variables, redeploy.
11. **Bootstrap** the admin, settings and law-firm invites.
12. **Legacy lead import**, if needed: through a bastion, after the Apps Script is switched off.
13. **Smoke tests on the `*.atlaes.de` hosts**:
    - health check
    - `/api/e2e` returns 404
    - CORS preflight
    - every app loads
    - a magic-link email arrives
    - OCR works
    - Places autocomplete works
    - a real €199 Checkout plus refund reaches `paid`
    - the next morning, the cron logs show sends
14. **DNS cutover** of the brand domains:
    1. Lower the TTLs ahead of time.
    2. Update the URLs, Stripe returns and OAuth origins.
    3. Rerun the smoke tests.
    4. Check canonical and hreflang tags.
    5. Submit the sitemaps.

## Can't be determined from the repo
- Secret values (GitHub and the CI account's SSM).
- Which account production should use, and who holds each DNS zone.
- How the brand domains are hosted today.
- Stripe live status.
- The production Lettershop and Lexware accounts.
- Whether the staging crons are failing today (needs CloudWatch).
