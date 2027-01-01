# Production setup (GPR launch)

Production is its own AWS account. It runs:
- the ATLAES site (`atlaes.de`, already live)
- the Germany Pension Refund site
- the admin / law-firm portal
- the API, database and daily crons

CompanyPension (the VBL app) stays on staging only. Deploys run from `main` through **Actions → Deploy Production** (`.github/workflows/deploy-production.yml`). Hosts are defined in `resources/domains.ts`.

| Host | What | DNS |
|---|---|---|
| `atlaes.de` | ATLAES site | Route 53 in the production account (automatic) |
| `admin.atlaes.de` | admin / law-firm portal | Route 53 (automatic) |
| `api.atlaes.de` | API | Route 53 (automatic) |
| `new.germanypensionrefund.com` | GPR site, test phase, not indexed | **Wix, by hand** |

## 1. AWS (production account)

1. **Deploy user.** Create an IAM user (or role) for GitHub Actions with admin rights in this account. Note the account ID.
2. **Route 53.** The `atlaes.de` hosted zone must be in this account. The workflow checks this.
3. **GPR certificate.**
   1. In ACM, switch to region **us-east-1** (CloudFront needs it there).
   2. Request a public certificate for `germanypensionrefund.com` and `*.germanypensionrefund.com`. The wildcard covers `new.` now and `www.` later.
   3. Choose DNS validation.
   4. Add the CNAME that ACM shows at Wix (step 2).
   5. Wait for the status to read **Issued**, then copy the ARN.
4. **SES (eu-central-1).**
   - Request production access (*Account dashboard → Request production access*). Until it is granted, mail only reaches verified addresses.
   - After the first deploy, open *Identities → germanypensionrefund.com* and add its 3 DKIM CNAME records at Wix (step 2).
5. **Stripe live.**
   1. In Stripe: *Developers → Event destinations → Amazon EventBridge*, choosing this account ID and `eu-central-1`.
   2. Associate the `aws.partner/stripe.com/ed_…` source (live sources have no `test_` in the name) under *EventBridge → Partner event sources* **before** the first deploy.

## 2. Wix DNS (germanypensionrefund.com)

Add these records. Leave the existing MX/SPF records alone, so the `refund@` mailbox keeps working.

| Type | Host | Value | When |
|---|---|---|---|
| CNAME | (from ACM) `_xxxx` | (from ACM) `_yyyy.acm-validations.aws` | before the first deploy |
| CNAME | `xxxx._domainkey` ×3 | `xxxx.dkim.amazonses.com` (from SES) | after the first deploy |
| TXT | `_dmarc` | `v=DMARC1; p=quarantine;` | only if none exists |
| CNAME | `new` | `dxxxx.cloudfront.net` (printed in the deploy run summary) | after the first deploy |

Before the `new` CNAME exists, the deploy reaches the site through CloudFront directly, so its checks still work.

## 3. GitHub: Settings → Environments → `production`

**Protection:** require reviewers, and limit deployments to the `main` branch.

**Secrets**

| Name | Value |
|---|---|
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | the production deploy user; without them GitHub falls back to the staging keys, and the workflow refuses that |
| `JWT_SECRET` | new value, ≥ 32 characters |
| `TOTP_ENCRYPTION_KEY` | new value, `openssl rand -hex 32`; keep an offline copy |
| `ADMIN_MIGRATION_TOKEN` | new value, ≥ 32 characters |
| `MISTRAL_API_KEY` | a separate production key is best |
| `STRIPE_SECRET_KEY` | `sk_live_…` |
| `LETTERSHOP_API_KEY`, `LETTERSHOP_API_SECRET` | optional while `LETTERSHOP_MODE` is `test` |
| `LEXOFFICE_API_KEY` | optional; creates real invoices |
| `STRIPE_WEBHOOK_SECRET` | optional |
| `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` | optional; add the production origins to the key's referrer list |

Staging's SST secrets (`sst secret set --stage staging`) are not visible to production. The workflow hands production its own values as `SST_SECRET_*`.

**Variables**

| Name | Value |
|---|---|
| `PRODUCTION_AWS_ACCOUNT_ID` | the production account ID |
| `GPR_CERT_ARN` | the issued us-east-1 certificate ARN |
| `STRIPE_EVENT_SOURCE` | `aws.partner/stripe.com/ed_…` (live; not `ed_test_…`) |
| `OPS_NOTIFICATION_EMAIL`, `LEADS_NOTIFY_EMAIL` | company mailboxes |
| `LETTERSHOP_MODE` | optional: `test` (default), `live` or `off` |
| `LEADS_V0900_GUIDE_URL`, `LEADS_WEGZUG_GUIDE_URL` | optional |
| `GPR_DOMAIN`, `GPR_ALLOW_INDEXING` | leave unset during the test phase |

## 4. Deploy

1. Merge `staging` into `main`.
2. Go to **Actions → Deploy Production → Run workflow**, choose branch `main`, and type `production`.
3. The run does the following:
   - checks the configuration
   - deploys
   - applies the database migrations
   - prints the Wix CNAME
   - smoke-tests the API, CORS, the three sites and whether search engines are kept out (`scripts/gpr-indexing.sh`)

## 5. Switching GPR to the main domain later

1. Set `GPR_DOMAIN=www.germanypensionrefund.com` and `GPR_ALLOW_INDEXING=true`, then deploy. The workflow refuses `GPR_ALLOW_INDEXING=true` on any other host, and afterwards checks that the site is open to search engines.
2. At Wix, point `www` at the CloudFront address and forward the apex to `www`.
3. Check that the canonical and hreflang tags (`apps/gpr/content/registries/links.ts`) match.
4. Submit the sitemap.
