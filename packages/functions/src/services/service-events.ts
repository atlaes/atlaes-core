import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../utils/db';
import { logger, toErrorMeta } from '../utils/logger';
import {
  claimsTable,
  resolveCaseType,
  type ClaimCaseType,
} from '../drizzle/schema/claims';
import { serviceEvents } from '../drizzle/schema/service-events';

/**
 * Service and referral events (shared.service_events, migration 0092).
 * `recordServiceEvent` is the only way to write one. Reports count these
 * rows; no staff member enters them.
 *
 * Never stored: names, e-mail addresses, employers, bank or passport data,
 * messages, file names, free text. The fields take codes, ids, dates and
 * amounts only, and anything else is refused.
 */
export const SERVICE_EVENTS = [
  /** The customer may need the service; not shown to them yet. */
  'service_opportunity',
  /** Shown or sent to the customer. The first time counts. */
  'service_offered',
  /** The customer started it or asked for a check. */
  'service_requested',
  /** The check has a result (`result`). */
  'service_result',
  /** The service was ordered. */
  'service_agreed',
  'service_completed',
  /** A fee or refund recorded elsewhere (`amountCents`, `reference`). */
  'service_fee_recorded',
  'service_refund_recorded',
  /** The referral card was shown to the customer. */
  'referral_offered',
  /** The customer (`userId`) introduced someone. */
  'referral_made',
  /** The reward owed to the customer (`userId`), apart from its payment. */
  'referral_reward_owed',
] as const;
export type ServiceEventName = (typeof SERVICE_EVENTS)[number];

/** VBL, ZVK and private company pensions are one service here. */
export const SERVICES = ['gpr', 'company_pension', 'income_tax'] as const;
export type ServiceName = (typeof SERVICES)[number];

/**
 * How the customer got into it. 'unknown': nothing shows how; never guess
 * one of the others, reports compare them.
 */
export const SERVICE_ROUTES = ['account', 'email', 'staff', 'unknown'] as const;
export type ServiceRoute = (typeof SERVICE_ROUTES)[number];

/** What the client app can say about how a claim was started. */
export const CLAIM_ENTRIES = ['account', 'email'] as const;
export type ClaimEntry = (typeof CLAIM_ENTRIES)[number];

const DAY_MS = 24 * 60 * 60 * 1000;
const EMAIL_MEDIUM = /^e-?mail$|^newsletter$/i;

/**
 * The route of a claim the client starts. An e-mail link counts when the
 * app says so or when the last recorded visit, within a day, came by one
 * (visits are only recorded with the client's consent). 'account' only
 * when the app says the claim was started from the client's claims page.
 */
export function claimStartRoute(
  entry: ClaimEntry | null | undefined,
  attribution: Record<string, unknown> | null | undefined,
  now = new Date()
): ServiceRoute {
  if (entry === 'email') return 'email';
  const touches = Array.isArray(attribution?.touches)
    ? attribution.touches
    : [];
  const last = touches[touches.length - 1] as
    | { at?: unknown; utmMedium?: unknown }
    | undefined;
  const age = now.getTime() - new Date(String(last?.at)).getTime();
  if (
    EMAIL_MEDIUM.test(String(last?.utmMedium ?? '').trim()) &&
    Math.abs(age) <= DAY_MS
  )
    return 'email';
  return entry ?? 'unknown';
}

const WITH_AMOUNT: readonly ServiceEventName[] = [
  'service_fee_recorded',
  'service_refund_recorded',
  'referral_reward_owed',
];

const uuid = z.string().uuid().nullish();
/** Letters, digits and separators: no spaces and no "@". */
const code = (max: number) =>
  z.string().regex(new RegExp(`^[A-Za-z0-9_:./-]{1,${max}}$`));

const inputSchema = z
  .object({
    event: z.enum(SERVICE_EVENTS),
    /**
     * What makes this event the only one of its kind, from ids, e.g.
     * `claim:<claim id>`. The event name is put in front; the same key
     * again adds nothing and keeps the first date.
     */
    key: code(200),
    /** Default: now. */
    occurredAt: z.date().optional(),
    /** The customer's account. */
    userId: uuid,
    /** The service the event is about. */
    service: z.enum(SERVICES).nullish(),
    /** The claim of that service. */
    claimId: uuid,
    /** For an additional service: where the customer came from. */
    originService: z.enum(SERVICES).nullish(),
    originClaimId: uuid,
    route: z.enum(SERVICE_ROUTES).nullish(),
    /** The part of the platform that recorded it, e.g. `claim_form`. */
    source: code(60),
    /** A code, never a sentence. */
    result: code(40).nullish(),
    amountCents: z.number().int().nonnegative().safe().nullish(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .nullish(),
    /** Number or id of the record behind it, e.g. an invoice number. */
    reference: code(100).nullish(),
    /** The staff member, when one did it. */
    actorId: uuid,
  })
  .strict()
  .refine(
    (e) =>
      WITH_AMOUNT.includes(e.event)
        ? e.amountCents != null && !!e.currency
        : e.amountCents == null && !e.currency,
    'Fee, refund and reward events need amount and currency; others have none'
  )
  .refine(
    (e) => e.event.startsWith('referral_') || !!e.service,
    'A service event needs its service'
  );
export type ServiceEventInput = z.input<typeof inputSchema>;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type ServiceEventStatus = 'recorded' | 'duplicate' | 'failed';

/**
 * Records one event. Never throws and never breaks the work it belongs to:
 * a refused or failed event is logged and answered with 'failed'. Pass the
 * transaction of that work, so the event is only kept when the work is; it
 * runs in a savepoint there.
 */
export async function recordServiceEvent(
  input: ServiceEventInput | ((tx: Tx) => Promise<ServiceEventInput>),
  within: Pick<typeof db, 'transaction'> | Tx = db
): Promise<ServiceEventStatus> {
  try {
    return await (within as typeof db).transaction(async (tx) => {
      const { key, ...event } = inputSchema.parse(
        typeof input === 'function' ? await input(tx) : input
      );
      const rows = await tx
        .insert(serviceEvents)
        .values({
          ...event,
          occurredAt: event.occurredAt ?? new Date(),
          dedupeKey: `${event.event}:${key}`,
        })
        .onConflictDoNothing({ target: serviceEvents.dedupeKey })
        .returning({ id: serviceEvents.id });
      return rows.length ? 'recorded' : 'duplicate';
    });
  } catch (error) {
    logger.error('Service event not recorded', toErrorMeta(error));
    return 'failed';
  }
}

export function serviceOfCase(caseType: ClaimCaseType): ServiceName {
  return caseType === 'drv_refund' ? 'gpr' : 'company_pension';
}

/**
 * Start, order and completion of a claim, once each. A customer who already
 * ordered the other service came from there: the first such claim is the
 * origin.
 *
 * Route: 'staff' when a staff member did it. An order or completion by the
 * client keeps the route the claim was started by; 'unknown' without one.
 */
export async function recordClaimEvent(
  event: 'service_requested' | 'service_agreed' | 'service_completed',
  claim: { id: string; userId: string; caseType: ClaimCaseType },
  how: Pick<ServiceEventInput, 'source' | 'actorId' | 'occurredAt'> & {
    /** For the start: `claimStartRoute`. */
    route?: ServiceRoute;
  },
  within?: Tx
): Promise<ServiceEventStatus> {
  return recordServiceEvent(async (tx) => {
    const service = serviceOfCase(claim.caseType);
    const ordered = await tx
      .select({
        id: claimsTable.id,
        caseType: claimsTable.caseType,
        pensionType: claimsTable.pensionType,
        applicationId: claimsTable.applicationId,
      })
      .from(claimsTable)
      .where(
        and(
          eq(claimsTable.userId, claim.userId),
          isNotNull(claimsTable.submittedAt)
        )
      )
      .orderBy(asc(claimsTable.submittedAt));
    const origin = ordered
      .map((c) => ({ id: c.id, service: serviceOfCase(resolveCaseType(c)) }))
      .find((c) => c.service !== service);
    const [start] = await tx
      .select({ route: serviceEvents.route })
      .from(serviceEvents)
      .where(
        eq(serviceEvents.dedupeKey, `service_requested:claim:${claim.id}`)
      );
    const route: ServiceRoute = how.actorId
      ? 'staff'
      : (how.route ?? (start?.route as ServiceRoute | null) ?? 'unknown');
    return {
      event,
      key: `claim:${claim.id}`,
      userId: claim.userId,
      service,
      claimId: claim.id,
      originService: origin?.service,
      originClaimId: origin?.id,
      ...how,
      route,
    };
  }, within);
}
