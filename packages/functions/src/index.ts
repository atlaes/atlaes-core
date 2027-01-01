import { Hono } from 'hono';
import { corsMiddleware } from './middleware/cors';
import { securityHeaders } from './middleware/security';
import { requestLogger } from './middleware/logger';
import { errorHandler } from './middleware/error-handler';
import { rateLimiter } from './middleware/rate-limiter';
import { logger } from './utils/logger';
import {
  env,
  assertMigrationTokenConfigured,
  assertJwtSecretConfigured,
} from './utils/env';

// Import routes
import health from './routes/health';
import auth from './routes/auth';
import authTwoFactor from './routes/auth-2fa';
import users from './routes/users';
import vbl from './routes/vbl';
import vblPendingCalculatorSessions from './routes/vbl-pending-calculator-sessions';
import vblReminders from './routes/vbl-reminders';
import gpr from './routes/gpr';
import claims from './routes/claims';
import claimPrefill from './routes/claim-prefill';
import withdrawals from './routes/withdrawals';
import documentsRouter from './routes/documents';
import signaturesRouter from './routes/signatures';
import admin from './routes/admin';
import lawFirm from './routes/law-firm';
import payoutCustomersAdmin from './routes/payout-customers-admin';
import fundsReceivedAdmin from './routes/funds-received-admin';
import lawFirmPayouts, { adminPayouts } from './routes/law-firm-payouts';
import lawFirmLetters, { adminLetters } from './routes/law-firm-letters';
import migrations from './routes/migrations';
import payments from './routes/payments';
import leads from './routes/leads';
import eligibilityLeads, {
  adminEligibilityLeads,
} from './routes/eligibility-leads';
import eligibilityExclusions, {
  adminEligibilityExclusions,
} from './routes/eligibility-exclusions';
import account from './routes/account';
import clientUpdatesAdmin from './routes/client-updates-admin';
import payout from './routes/payout';
import payoutAdmin from './routes/payout-admin';
import integrationsAdmin from './routes/integrations-admin';
import directSubmissionAdmin from './routes/direct-submission-admin';
import claimReviewAdmin from './routes/claim-review-admin';
import blog, { adminBlog } from './routes/blog';
import partnersAdmin from './routes/partners-admin';
import partnerRegisterAdmin from './routes/partner-register-admin';
import { withPartnerRegister } from './services/partner-register-store';
import staffAdmin from './routes/staff-admin';
import staffTasksAdmin from './routes/staff-tasks-admin';
import lawFirmMonitorAdmin from './routes/law-firm-monitor-admin';
import managementFiguresAdmin from './routes/management-figures-admin';
import managementAdmin from './routes/management-admin';
import officeCallsAdmin, {
  pensionOfficesAdmin,
} from './routes/office-calls-admin';
import staffHomeAdmin from './routes/staff-home-admin';
import staffAlertsAdmin from './routes/staff-alerts-admin';
import staffCoverAdmin from './routes/staff-cover-admin';
import scheduledRunsAdmin from './routes/scheduled-runs-admin';
import moveCheckAdmin from './routes/move-check-admin';
import {
  accountOriginals,
  adminOriginals,
  firmOriginals,
} from './routes/paper-originals';
import internalReviewsAdmin from './routes/internal-reviews-admin';
import privacyAdmin from './routes/privacy-admin';
import packVersionsAdmin from './routes/pack-versions-admin';
import survivorPackAdmin from './routes/survivor-pack-admin';
import eligibilityDecisionsAdmin from './routes/eligibility-decisions-admin';
import identityWindowAdmin from './routes/identity-window-admin';
import applicationReminders, {
  applicationRemindersAdmin,
} from './routes/application-reminders';
import documentRemindersAdmin from './routes/document-reminders';
import correctionHoldsAdmin from './routes/correction-holds-admin';
import identityCorrectionsAdmin from './routes/identity-corrections-admin';
import documentSigningAdmin, {
  accountSigning,
} from './routes/document-signing';
import clarificationsAdmin, {
  accountClarification,
} from './routes/clarifications';
import childRaisingAdmin, { accountChildRaising } from './routes/child-raising';
import clientRequestsAdmin from './routes/client-requests-admin';
import rejectionsAdmin from './routes/rejections-admin';
import documentDispatchesAdmin from './routes/document-dispatches-admin';
import accountFilesAdmin from './routes/account-files-admin';
import {
  accountOtherRefunds,
  serviceChecksAdmin,
} from './routes/service-checks';
import complaintsAdmin from './routes/complaints-admin';
import summitfxAdmin from './routes/summitfx-admin';
import summitfxPortal from './routes/summitfx-portal';
import officeTimesAdmin from './routes/office-times-admin';
import inactiveOrdersAdmin from './routes/inactive-orders-admin';
import manualApplicationsAdmin from './routes/manual-applications-admin';
import refilingsAdmin, { firmRefilings } from './routes/refilings';
import objectionsAdmin from './routes/objections-admin';
import employersRoute from './routes/employers';
import employersAdmin from './routes/employers-admin';
import e2e from './routes/e2e';
import files from './routes/files';
import reviewOptOut from './routes/review-opt-out';
import contactHistoryAdmin from './routes/contact-history-admin';
import {
  accountFriends,
  adminFriends,
  publicFriends,
} from './routes/friend-referrals';
import { customerViewGate } from './middleware/customer-view';
import { accountSiteGate, claimSiteGate } from './middleware/service-site';
import customerView, { customerViewsAdmin } from './routes/customer-view';

// Fail fast before serving traffic if this backend would expose
// /api/migrations/run with the publicly-known dev token, or sign sessions
// with the dev JWT secret.
assertMigrationTokenConfigured();
assertJwtSecretConfigured();

const app = new Hono();

// Global middleware
app.use('*', corsMiddleware);
app.use('*', securityHeaders);
app.use('*', requestLogger);
// Per-address flood protection for the whole API (in memory per container,
// see middleware/rate-limiter.ts). Generous on purpose: the apps fire bursts
// of requests per page and offices share one address; the sensitive routes
// (magic link, withdrawals, OCR, leads) add their own, tighter limits.
app.use('*', rateLimiter({ windowMs: 60 * 1000, max: 300 }));
app.use('*', errorHandler);
// Staff "View as customer": refuses everything but listed reads. Must stay
// before every route.
app.use('*', customerViewGate);
// Each client site works on the claims of its own service only.
app.use('/api/claims/*', claimSiteGate);
app.use('/api/account/*', accountSiteGate);

// Routes
app.route('/api/health', health);
app.route('/api/auth/2fa', authTwoFactor);
app.route('/api/auth', auth);
app.route('/api/users', users);
app.route('/api/vbl/pending-calculator-sessions', vblPendingCalculatorSessions);
app.route('/api/vbl/reminders', vblReminders);
app.route('/api/vbl', vbl);
app.route('/api/gpr', gpr);
app.route('/api/claims', claims);
app.route('/api/claims', claimPrefill);
app.route('/api/withdrawals', withdrawals);
app.route('/api/documents', documentsRouter);
app.route('/api/signatures', signaturesRouter);
app.route('/api/admin', admin);
app.route('/api/law-firm/payouts', lawFirmPayouts);
app.route('/api/law-firm/letters', lawFirmLetters);
app.route('/api/law-firm/originals', firmOriginals);
app.route('/api/law-firm/refilings', firmRefilings);
app.route('/api/law-firm', lawFirm);
app.route('/api/admin/payouts', adminPayouts);
app.route('/api/admin/funds', fundsReceivedAdmin);
app.route('/api/admin/payout-customers', payoutCustomersAdmin);
app.route('/api/admin/letters', adminLetters);
app.route('/api/migrations', migrations);
app.route('/api/payments', payments);
// A visit is matched with the partner register (services/partners.ts).
for (const path of ['/api/leads', '/api/eligibility-leads', '/api/claims'])
  app.use(path, withPartnerRegister);
app.route('/api/leads', leads);
app.route('/api/eligibility-leads', eligibilityLeads);
app.route('/api/eligibility-exclusions', eligibilityExclusions);
app.route('/api/account/originals', accountOriginals);
app.route('/api/account/other-refunds', accountOtherRefunds);
app.route('/api/friend-referrals', publicFriends);
app.route('/api/account/friend-referral', accountFriends);
app.route('/api/account', account);
app.route('/api/admin/client-updates', clientUpdatesAdmin);
app.route('/api/account/payout', payout);
app.route('/api/admin/payout', payoutAdmin);
app.route('/api/admin/integrations', integrationsAdmin);
app.route('/api/admin/direct-submission', directSubmissionAdmin);
app.route('/api/admin/review', claimReviewAdmin);
app.route('/api/admin/blog', adminBlog);
app.route('/api/admin/eligibility-leads', adminEligibilityLeads);
app.route('/api/admin/eligibility-exclusions', adminEligibilityExclusions);
app.route('/api/admin/partners', partnerRegisterAdmin);
app.route('/api/admin/partners', partnersAdmin);
app.route('/api/admin/staff', staffAdmin);
app.route('/api/admin/staff-tasks', staffTasksAdmin);
app.route('/api/admin/office-calls', officeCallsAdmin);
app.route('/api/admin/pension-offices', pensionOfficesAdmin);
app.route('/api/admin/staff-home', staffHomeAdmin);
app.route('/api/admin/law-firm-monitor', lawFirmMonitorAdmin);
app.route('/api/admin/management-figures', managementFiguresAdmin);
app.route('/api/admin/management', managementAdmin);
app.route('/api/admin/staff-alerts', staffAlertsAdmin);
app.route('/api/admin/staff-cover', staffCoverAdmin);
app.route('/api/admin/scheduled-runs', scheduledRunsAdmin);
app.route('/api/admin/move-check', moveCheckAdmin);
app.route('/api/admin/internal-reviews', internalReviewsAdmin);
app.route('/api/admin/employers', employersAdmin);
app.route('/api/admin/privacy', privacyAdmin);
app.route('/api/admin/pack-versions', packVersionsAdmin);
app.route('/api/admin/survivor-pack', survivorPackAdmin);
app.route('/api/admin/eligibility-decisions', eligibilityDecisionsAdmin);
app.route('/api/admin/correction-holds', correctionHoldsAdmin);
app.route('/api/admin/identity-corrections', identityCorrectionsAdmin);
app.route('/api/admin/client-requests', clientRequestsAdmin);
app.route('/api/admin/document-signing', documentSigningAdmin);
app.route('/api/account/signing', accountSigning);
app.route('/api/admin/clarifications', clarificationsAdmin);
app.route('/api/account/clarification', accountClarification);
app.route('/api/admin/child-raising', childRaisingAdmin);
app.route('/api/account/child-raising', accountChildRaising);
app.route('/api/admin/identity-window', identityWindowAdmin);
app.route('/api/application-reminders', applicationReminders);
app.route('/api/admin/application-reminders', applicationRemindersAdmin);
app.route('/api/admin/document-reminders', documentRemindersAdmin);
app.route('/api/admin/rejections', rejectionsAdmin);
app.route('/api/admin/paper-originals', adminOriginals);
app.route('/api/admin/document-dispatches', documentDispatchesAdmin);
app.route('/api/admin/account-files', accountFilesAdmin);
app.route('/api/admin/service-checks', serviceChecksAdmin);
app.route('/api/admin/complaints', complaintsAdmin);
app.route('/api/admin/summitfx', summitfxAdmin);
app.route('/api/summitfx', summitfxPortal);
app.route('/api/admin/office-times', officeTimesAdmin);
app.route('/api/admin/inactive-orders', inactiveOrdersAdmin);
app.route('/api/admin/refilings', refilingsAdmin);
app.route('/api/admin/manual-applications', manualApplicationsAdmin);
app.route('/api/admin/objections', objectionsAdmin);
app.route('/api/blog', blog);
app.route('/api/employers', employersRoute);
app.route('/api/files', files);
app.route('/api/review-opt-out', reviewOptOut);
app.route('/api/admin/contact-history', contactHistoryAdmin);
app.route('/api/admin/friend-referrals', adminFriends);
app.route('/api/customer-view', customerView);
app.route('/api/admin/customer-views', customerViewsAdmin);
// Staging e2e support; 404 unless the e2e guard passes (utils/e2e.ts).
app.route('/api/e2e', e2e);

// Root endpoint
app.get('/', (c) => {
  return c.json({
    message: 'VBL Unified Platform API',
    version: '1.0.0',
    environment: env.NODE_ENV,
    timestamp: new Date().toISOString(),
  });
});

// 404 handler
app.notFound((c) => {
  return c.json(
    {
      error: 'Not Found',
      message: 'The requested resource was not found',
      path: c.req.path,
    },
    404
  );
});

// Run startup migrations before starting server
import { runStartupMigrations } from './utils/db';
import { startEcbRefresh } from './services/payout-flow/ecb';
import { startLetterSweep } from './services/drv-letters/reading-sweep';
runStartupMigrations();

// Start server (both development and production)
const port = env.PORT || 3001;
logger.info(`Starting server on port ${port}`);

// Start the server using Node.js built-in server
const { serve } = require('@hono/node-server');
serve({
  fetch: app.fetch,
  port: Number(port),
});

if (process.env.NODE_ENV !== 'test') startEcbRefresh();
if (process.env.NODE_ENV !== 'test') startLetterSweep();

console.log(`🚀 Server running at http://localhost:${port}`);
console.log(`📊 Health check: http://localhost:${port}/api/health`);

export default app;
