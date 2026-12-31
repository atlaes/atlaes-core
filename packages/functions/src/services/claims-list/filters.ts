/**
 * The filters of the Claims list that the database answers. Shared by
 * ClaimsApplicationService.getAllClaims and the views, so both find the
 * same claims. Needs `users` joined, for the search by e-mail.
 */

import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import {
  claimsTable,
  effectiveHandlingRouteSql,
} from '../../drizzle/schema/claims';
import { users } from '../../drizzle/schema/shared';

export interface ClaimListFilters {
  /** Only these claims. */
  ids?: string[];
  status?: string;
  handlingRoute?: string;
  pensionType?: string;
  caseType?: string;
  /** 'any' = every claim on hold, else one ClaimSubmissionHold. */
  submissionHold?: string;
  /** ATLAES check: 'open' = pending or correction requested. */
  reviewStatus?: string;
  search?: string;
}

/** Filters that can narrow the list alone, see `listOnly` in ./index. */
export const LIST_ONLY_FILTERS = [
  'status',
  'caseType',
  'handlingRoute',
  'reviewStatus',
  'submissionHold',
] as const satisfies readonly (keyof ClaimListFilters)[];

export function claimListConditions(
  filters: ClaimListFilters
): SQL | undefined {
  // Build where clause. A NULL handling_route means "not chosen", so
  // filter on the effective route (bAV and DRV → law firm, VBL direct;
  // same rule as defaultHandlingRoute).
  const conditions: SQL[] = filters.ids
    ? [inArray(claimsTable.id, filters.ids)]
    : [];
  if (filters.status) conditions.push(eq(claimsTable.status, filters.status));
  if (filters.handlingRoute) {
    conditions.push(
      sql`${effectiveHandlingRouteSql()} = ${filters.handlingRoute}`
    );
  }
  if (filters.pensionType) {
    conditions.push(eq(claimsTable.pensionType, filters.pensionType));
  }
  if (filters.caseType) {
    conditions.push(eq(claimsTable.caseType, filters.caseType));
  }
  if (filters.submissionHold === 'any') {
    conditions.push(sql`${claimsTable.submissionHold} is not null`);
  } else if (filters.submissionHold) {
    conditions.push(eq(claimsTable.submissionHold, filters.submissionHold));
  }
  if (filters.reviewStatus) {
    // Only open law-firm claims: a rejected or completed claim, or one
    // switched to direct, has nothing left to check.
    conditions.push(
      filters.reviewStatus === 'open'
        ? inArray(claimsTable.reviewStatus, ['pending', 'changes_requested'])
        : eq(claimsTable.reviewStatus, filters.reviewStatus),
      inArray(claimsTable.status, ['submitted', 'processing']),
      sql`${effectiveHandlingRouteSql()} = 'law_firm'`
    );
  }
  // Search by claimant name, account email or the law firm's file number.
  const search = filters.search?.trim();
  if (search) {
    const pattern = `%${search}%`;
    conditions.push(
      sql`(
        concat(coalesce(${claimsTable.firstName}, ''), ' ', coalesce(${claimsTable.lastName}, '')) ILIKE ${pattern}
        OR ${users.email} ILIKE ${pattern}
        OR coalesce(${claimsTable.lawFirmRef}, '') ILIKE ${pattern}
        OR ${claimsTable.id}::text ILIKE ${pattern}
      )`
    );
  }
  return conditions.length ? and(...conditions) : undefined;
}
