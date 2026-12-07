import { Router } from 'express';
import { NotFoundError } from '@/lib/errors';
import { currentUser, requireAuth } from '@/middleware/auth';
import { authRateLimit } from '@/middleware/rate-limit';
import { loginSchema, registerSchema } from './auth.schemas';
import * as auth from './auth.service';

export const authRouter = Router();

authRouter.post('/register', authRateLimit, async (req, res) => {
  const { email, password } = registerSchema.parse(req.body);
  res.status(201).json(await auth.register(email, password));
});

authRouter.post('/login', authRateLimit, async (req, res) => {
  const { email, password } = loginSchema.parse(req.body);
  res.json(await auth.login(email, password));
});

authRouter.get('/me', requireAuth, async (req, res) => {
  const user = await auth.getUser(currentUser(req).id);
  if (!user) throw new NotFoundError('User no longer exists');
  res.json(user);
});
