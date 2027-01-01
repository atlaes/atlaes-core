/**
 * Settings that hold one value per service: { gpr, bav }. Whoever edits one
 * service sends only that part; the other keeps what is saved (handover
 * v1.2 ch. 12: a GPR edit must never change another service's settings).
 * Fields the screen does not show keep their saved value too. Pure.
 */

const PER_PRODUCT: readonly string[] = ['payout_timers', 'payout_reviews'];
const PRODUCTS = ['gpr', 'bav'] as const;

export const isPerProduct = (key: string): boolean => PER_PRODUCT.includes(key);

const record = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;

/** The whole value to check and save; null when no service is in the input. */
export function mergeProducts(
  saved: unknown,
  input: unknown
): Record<string, unknown> | null {
  const sent = record(input);
  if (!sent || !PRODUCTS.some((p) => record(sent[p]))) return null;
  const before = record(saved);
  return Object.fromEntries(
    PRODUCTS.map((p) => [
      p,
      // Something else than an object goes on as it is and is refused.
      p in sent && !record(sent[p])
        ? sent[p]
        : { ...record(before?.[p]), ...record(sent[p]) },
    ])
  );
}
