import { Resource } from 'sst';

/**
 * SST delivers links differently per compute type (see utils/env.ts):
 *   - `sst.aws.Service` (the Fargate backend) gets `SST_RESOURCE_<name>`
 *     env vars;
 *   - `sst.aws.Function` (the crons, the Stripe webhook) gets only the
 *     encrypted bundle that `Resource` reads, and no `SST_RESOURCE_*`.
 *
 * Probing only the env var makes every Lambda behave like local dev:
 * mail is logged instead of sent, S3 calls are skipped. Always probe both.
 */
function fromEnv(name: string): Record<string, unknown> | undefined {
  const raw = process.env[`SST_RESOURCE_${name}`];
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function fromResource(name: string): Record<string, unknown> | undefined {
  try {
    // `Resource` is a Proxy that throws for names that aren't linked.
    if (!(name in Resource)) return undefined;
    return (Resource as unknown as Record<string, Record<string, unknown>>)[
      name
    ];
  } catch {
    return undefined;
  }
}

/** The resource is linked to this process (backend or Lambda). */
export function isLinked(name: string): boolean {
  return fromEnv(name) !== undefined || fromResource(name) !== undefined;
}

/** A linked bucket's name, or undefined when it isn't linked. */
export function linkedBucketName(name: string): string | undefined {
  const value = fromEnv(name)?.name ?? fromResource(name)?.name;
  return typeof value === 'string' && value ? value : undefined;
}
