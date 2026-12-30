/** Browser titles of the client pages, in the marketing pages' pattern. */
export const PRODUCT_NAME = 'Germany Pension Refund';

export const PAGE_TITLES = {
  default: PRODUCT_NAME,
  signIn: `Sign in | ${PRODUCT_NAME}`,
  account: `Your account | ${PRODUCT_NAME}`,
  claims: `Your claims | ${PRODUCT_NAME}`,
} as const;
