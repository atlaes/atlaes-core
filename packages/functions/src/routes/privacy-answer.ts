/** Checks the input of a privacy route and turns its result into JSON. */

import type { Context } from 'hono';
import type { z } from 'zod';
import { staffRoleOf } from '../middleware/roles';
import { StaffTaskError } from '../services/staff-tasks';
import { logger, toErrorMeta } from '../utils/logger';
import type { TaskViewer } from '../utils/staff-tasks';

export async function answer<T extends z.ZodTypeAny>(
  c: Context,
  schema: T,
  run: (data: z.output<T>, viewer: TaskViewer) => Promise<object>,
  status: 200 | 201 = 200
): Promise<Response> {
  const input =
    c.req.method === 'GET'
      ? c.req.query()
      : await c.req.json().catch(() => ({}));
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    return c.json(
      {
        success: false,
        error: parsed.error.issues[0]?.message ?? 'Validation failed',
        details: parsed.error.flatten(),
      },
      400
    );
  try {
    const viewer = { id: c.get('user').id, role: await staffRoleOf(c) };
    const result = await run(parsed.data, viewer);
    return c.json({ success: true, ...result }, status);
  } catch (error) {
    if (error instanceof StaffTaskError)
      return c.json(
        { success: false, error: error.message, code: error.code },
        error.status
      );
    logger.error('Privacy route failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
}
