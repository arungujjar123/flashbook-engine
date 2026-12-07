import type { RequestHandler } from 'express';
import type { Role } from '@/generated/prisma/client';
import { ForbiddenError, UnauthorizedError } from '@/lib/errors';
import { type AuthUser, verifyToken } from '@/modules/auth/auth.service';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

/** Requires a valid `Authorization: Bearer <jwt>` header and sets `req.user`. */
export const requireAuth: RequestHandler = (req, _res, next) => {
  const header = req.header('authorization');
  const match = header?.match(/^Bearer (.+)$/i);
  if (!match?.[1]) throw new UnauthorizedError();
  req.user = verifyToken(match[1]);
  next();
};

/** Use after `requireAuth`. */
export function requireRole(role: Role): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) throw new UnauthorizedError();
    if (req.user.role !== role) throw new ForbiddenError();
    next();
  };
}

/** The authenticated user; only call in handlers behind `requireAuth`. */
export function currentUser(req: Express.Request): AuthUser {
  if (!req.user) throw new UnauthorizedError();
  return req.user;
}
