/** 42P01: between a deploy and its migration a new table is missing. */
export function isMissingTable(error: unknown): boolean {
  const e = error as { code?: string; cause?: { code?: string } } | null;
  return e?.code === '42P01' || e?.cause?.code === '42P01';
}

/** Postgres `undefined_column` (42703), for the same window. */
export function isMissingColumn(error: unknown): boolean {
  const e = error as { code?: string; cause?: { code?: string } } | null;
  return e?.code === '42703' || e?.cause?.code === '42703';
}

/** Runs a read; `fallback` while its table does not exist yet. */
export async function whenTableExists<T>(
  read: () => PromiseLike<T>,
  fallback: T
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!isMissingTable(error)) throw error;
    return fallback;
  }
}
