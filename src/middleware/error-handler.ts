import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError, NotFoundError } from '@/lib/errors';
import { isRecordNotFound, isUniqueViolation } from '@/lib/prisma-errors';

export const notFound: RequestHandler = (req, _res, next) => {
  next(new NotFoundError(`Route ${req.method} ${req.path} not found`));
};

/** Every error leaves the API in one shape: { error: { code, message, details?, requestId } }. */
export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  let status = 500;
  let code = 'INTERNAL_ERROR';
  let message = 'Something went wrong';
  let details: unknown;

  if (err instanceof AppError) {
    ({ statusCode: status, code, message, details } = err);
  } else if (err instanceof ZodError) {
    status = 400;
    code = 'VALIDATION_ERROR';
    message = 'Request validation failed';
    details = err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
  } else if (isUniqueViolation(err)) {
    // Safety net: services translate the conflicts they expect into specific codes.
    status = 409;
    code = 'CONFLICT';
    message = 'This conflicts with an existing record';
  } else if (isRecordNotFound(err)) {
    status = 404;
    code = 'NOT_FOUND';
    message = 'Resource not found';
  } else if (err?.type === 'entity.parse.failed') {
    status = 400;
    code = 'INVALID_JSON';
    message = 'Request body is not valid JSON';
  }

  if (status >= 500) req.log.error({ err }, 'unhandled error');
  if (err instanceof AppError) res.set(err.headers);

  res.status(status).json({
    error: { code, message, ...(details !== undefined && { details }), requestId: req.id },
  });
};
