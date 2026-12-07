import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { config } from '@/config';
import { ConflictError, UnauthorizedError } from '@/lib/errors';
import { prisma } from '@/lib/prisma';
import { isUniqueViolation } from '@/lib/prisma-errors';
import type { Role } from '@/generated/prisma/client';

export type AuthUser = { id: string; role: Role };

type PublicUser = { id: string; email: string; role: Role; createdAt: Date };

const JWT_ALGORITHM = 'HS256';

// Compared against when the email is unknown, so login takes the same time either way
// and response timing does not reveal which emails are registered.
const DUMMY_HASH = bcrypt.hashSync('timing-equaliser', config.BCRYPT_ROUNDS);

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, config.BCRYPT_ROUNDS);
}

export function signToken(user: AuthUser): string {
  return jwt.sign({ role: user.role }, config.JWT_SECRET, {
    algorithm: JWT_ALGORITHM,
    subject: user.id,
    expiresIn: config.JWT_TTL_SECONDS,
  });
}

export function verifyToken(token: string): AuthUser {
  try {
    const payload = jwt.verify(token, config.JWT_SECRET, { algorithms: [JWT_ALGORITHM] });
    if (typeof payload === 'string' || !payload.sub || !payload.role)
      throw new Error('bad payload');
    return { id: payload.sub, role: payload.role as Role };
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) {
      throw new UnauthorizedError('Token has expired', 'TOKEN_EXPIRED');
    }
    throw new UnauthorizedError('Invalid token', 'INVALID_TOKEN');
  }
}

function authResponse(user: PublicUser) {
  return {
    token: signToken(user),
    expiresIn: config.JWT_TTL_SECONDS,
    user: { id: user.id, email: user.email, role: user.role },
  };
}

const publicUserFields = { id: true, email: true, role: true, createdAt: true } as const;

export async function register(email: string, password: string) {
  const passwordHash = await hashPassword(password);
  try {
    const user = await prisma.user.create({
      data: { email, passwordHash },
      select: publicUserFields,
    });
    return authResponse(user);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new ConflictError('EMAIL_TAKEN', 'An account with this email already exists');
    }
    throw err;
  }
}

export async function login(email: string, password: string) {
  const user = await prisma.user.findUnique({ where: { email } });
  const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !ok) {
    throw new UnauthorizedError('Email or password is incorrect', 'INVALID_CREDENTIALS');
  }
  return authResponse(user);
}

export function getUser(id: string) {
  return prisma.user.findUnique({ where: { id }, select: publicUserFields });
}
