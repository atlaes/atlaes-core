/** One page of a list that was filtered before it was counted. */

export const PAGE_SIZE = 25;

export interface Page<T> {
  rows: T[];
  total: number;
  page: number;
  limit: number;
}

export function pageOf<T>(all: T[], page = 1, limit = PAGE_SIZE): Page<T> {
  return {
    rows: all.slice((page - 1) * limit, page * limit),
    total: all.length,
    page,
    limit,
  };
}
