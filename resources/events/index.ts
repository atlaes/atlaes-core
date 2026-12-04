import { vpc } from '../network';
import { postgres } from '../database';

// Stripe partner event source (Stripe Dashboard > Developers > Event
// destinations > Amazon EventBridge, then associated in the AWS console under
// EventBridge > Partner event sources). Each Stripe mode has its own source:
// test mode for staging, live mode for production. Set per stage with
// STRIPE_EVENT_SOURCE (GitHub variable in the deploy workflow); the source
// must be associated before the deploy, since the rule is created on it.
const STAGING_TEST_EVENT_SOURCE =
  'aws.partner/stripe.com/ed_test_61UJ1wWnKXkg5su2316TbDu8SjBCjcQWuI5rJGWrQ5FI';

function stripeEventSource(): string {
  const configured = process.env.STRIPE_EVENT_SOURCE?.trim() ?? '';
  if ($app.stage === 'production') {
    if (!configured.startsWith('aws.partner/stripe.com/ed_live_')) {
      throw new Error(
        'STRIPE_EVENT_SOURCE must be the live-mode Stripe partner event source ' +
          '(aws.partner/stripe.com/ed_live_…) to deploy production.'
      );
    }
    return configured;
  }
  if (configured.startsWith('aws.partner/stripe.com/ed_live_')) {
    throw new Error(
      `STRIPE_EVENT_SOURCE is a live-mode source; stage "${$app.stage}" must use test mode`
    );
  }
  return configured || STAGING_TEST_EVENT_SOURCE;
}

const STRIPE_EVENT_SOURCE = stripeEventSource();

// Lambda function — sst.aws.Function gives us esbuild bundling + SST link
const stripeWebhookFn = new sst.aws.Function('StripeWebhookHandler', {
  handler: 'packages/functions/src/stripe-webhook.handler',
  runtime: 'nodejs20.x',
  timeout: '30 seconds',
  memory: '256 MB',
  vpc,
  link: [postgres],
  environment: { NODE_ENV: 'production' },
});

// EventBridge rule on the Stripe partner event bus
const rule = new aws.cloudwatch.EventRule('StripeWebhookRule', {
  name: `atlaes-${$app.stage}-stripe-webhook`,
  eventBusName: STRIPE_EVENT_SOURCE,
  eventPattern: JSON.stringify({
    // Delayed methods (SEPA Direct Debit, ...) complete Checkout first and
    // confirm the money days later (PaymentService.handleWebhookEvent).
    'detail-type': [
      'checkout.session.completed',
      'checkout.session.async_payment_succeeded',
      'checkout.session.async_payment_failed',
    ],
  }),
});

new aws.lambda.Permission('StripeWebhookPermission', {
  action: 'lambda:InvokeFunction',
  function: stripeWebhookFn.arn,
  principal: 'events.amazonaws.com',
  sourceArn: rule.arn,
});

new aws.cloudwatch.EventTarget('StripeWebhookTarget', {
  rule: rule.name,
  eventBusName: STRIPE_EVENT_SOURCE,
  arn: stripeWebhookFn.arn,
});

export { stripeWebhookFn };
