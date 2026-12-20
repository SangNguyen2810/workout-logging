import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const REQUEST_ID_HEADER = 'x-request-id';

type WithId = IncomingMessage & { id?: string };

/**
 * The request id: the caller's `x-request-id` or a new UUID, set once on the request and echoed in the
 * response. Assigned by middleware ahead of the body parser, so errors it raises carry the id too;
 * the logger reuses it.
 */
export function requestId(req: WithId, res: ServerResponse): string {
  if (req.id) return req.id;
  const incoming = req.headers[REQUEST_ID_HEADER];
  const id =
    typeof incoming === 'string' && incoming.length > 0
      ? incoming
      : randomUUID();
  req.id = id;
  res.setHeader(REQUEST_ID_HEADER, id);
  return id;
}

export function requestIdMiddleware(
  req: WithId,
  res: ServerResponse,
  next: () => void,
): void {
  requestId(req, res);
  next();
}
