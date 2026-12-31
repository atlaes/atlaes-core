/**
 * The role of the payment provider's operator (launch task 114) opens the
 * payment portal and its own sign-in, nothing else: not even the routes
 * every signed-in client may use. Pure.
 */
export const PAYMENT_OPERATOR = 'payment_operator';

export const isPaymentOperator = (role: string | null | undefined): boolean =>
  role === PAYMENT_OPERATOR;

const OPEN = /^\/api\/(summitfx|auth)(\/|$)/;

/** True for every other role. */
export const operatorMayUse = (
  role: string | null | undefined,
  path: string
): boolean => !isPaymentOperator(role) || OPEN.test(path);
