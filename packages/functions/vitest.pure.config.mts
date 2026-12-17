import { defineConfig } from 'vitest/config';

// Pure-module config for the DRV pack: no Postgres setup/teardown.
// Run: pnpm exec vitest run --config vitest.pure.config.mts
export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: [
      'src/services/drv-pack/**/*.test.ts',
      'src/services/law-firm-rules.test.ts',
      'src/services/claim-review-rules.test.ts',
      'src/services/law-firm-pack.test.ts',
      'src/services/gpr-payout/**/*.test.ts',
      'src/services/provider-refund/**/*.test.ts',
      'src/services/payout-flow/payout-flow.test.ts',
      'src/services/payout-flow/transfermate-sheet.test.ts',
      'src/services/payout-flow/escrow.test.ts',
      'src/services/payout-flow/intake-profiles.test.ts',
      'src/services/payout-emails/**/*.test.ts',
    ],
    exclude: ['node_modules', 'dist'],
    testTimeout: 60000,
    isolate: false,
    fileParallelism: false,
  },
});
