/**
 * Does this failed answer mean that the session is over? Anything else (no
 * connection, 429, 503 while the server cannot check the session) says
 * nothing about it: the tokens stay, and the next request tries again.
 */
export function sessionIsOver(error: unknown): boolean {
  const status = (error as { response?: { status?: number } } | null)?.response
    ?.status;
  return status === 400 || status === 401 || status === 404;
}
