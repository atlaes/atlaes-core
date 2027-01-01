/** What the builder of the pack warned about, from the answer's header. */
export function packWarnings(header: unknown): string[] {
  if (typeof header !== 'string' || !header) return [];
  try {
    const list: unknown = JSON.parse(decodeURIComponent(header));
    return Array.isArray(list)
      ? list.filter((w): w is string => typeof w === 'string')
      : [];
  } catch {
    return [];
  }
}
