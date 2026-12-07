import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

const HEADER = 'x-request-id';
const VALID_ID = /^[\w-]{1,128}$/;

/**
 * Reuses a safe incoming X-Request-Id or creates one, and echoes it back on the response.
 * `req.id` is typed by pino-http, which picks it up via `genReqId` so every log line carries it.
 */
export const requestId: RequestHandler = (req, res, next) => {
  const incoming = req.header(HEADER);
  const id = incoming && VALID_ID.test(incoming) ? incoming : randomUUID();
  req.id = id;
  res.setHeader(HEADER, id);
  next();
};
