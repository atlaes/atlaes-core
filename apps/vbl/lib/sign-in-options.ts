/**
 * "Continue with Apple" on the sign-in page. The button sends the visitor to
 * the address from `GET /auth/apple/authorize`, which the backend does not
 * have yet (only `/apple/verify`). Set to true once that route exists:
 * packages/functions/src/utils/vbl-sign-in-options.test.ts compares the two.
 */
export const APPLE_SIGN_IN_AVAILABLE: boolean = false;
