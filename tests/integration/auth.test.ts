import jwt from 'jsonwebtoken';
import request from 'supertest';
import { createApp } from '@/app';
import { config } from '@/config';
import { prisma } from '@/lib/prisma';
import { createUser, resetDatabase, TEST_PASSWORD } from '../helpers/factories';

const app = createApp();

beforeEach(resetDatabase);
afterAll(() => prisma.$disconnect());

describe('POST /auth/register', () => {
  it('creates a USER account and returns a token, never the password hash', async () => {
    const res = await request(app)
      .post('/auth/register')
      .send({ email: 'New.User@Example.com', password: 'longenough' });

    expect(res.status).toBe(201);
    expect(res.body.token).toEqual(expect.any(String));
    expect(res.body.user).toEqual({
      id: expect.any(String),
      email: 'new.user@example.com',
      role: 'USER',
    });
    expect(JSON.stringify(res.body)).not.toMatch(/password/i);
  });

  it('ignores a role in the body, so nobody can register as ADMIN', async () => {
    const res = await request(app)
      .post('/auth/register')
      .send({ email: 'sneaky@example.com', password: 'longenough', role: 'ADMIN' });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('USER');
  });

  it('rejects a duplicate email (case-insensitive) with 409', async () => {
    await request(app).post('/auth/register').send({ email: 'a@b.com', password: 'longenough' });
    const res = await request(app)
      .post('/auth/register')
      .send({ email: 'A@B.com', password: 'longenough' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('validates the body', async () => {
    const res = await request(app)
      .post('/auth/register')
      .send({ email: 'nope', password: 'short' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.map((d: { path: string }) => d.path).sort()).toEqual([
      'email',
      'password',
    ]);
  });
});

describe('POST /auth/login', () => {
  it('returns a token that works on /auth/me', async () => {
    const user = await createUser();
    const login = await request(app)
      .post('/auth/login')
      .send({ email: user.email, password: TEST_PASSWORD });
    expect(login.status).toBe(200);

    const me = await request(app)
      .get('/auth/me')
      .set('Authorization', `Bearer ${login.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ id: user.id, email: user.email, role: 'USER' });
  });

  it('gives the same 401 for a wrong password and an unknown email', async () => {
    const user = await createUser();
    const wrongPassword = await request(app)
      .post('/auth/login')
      .send({ email: user.email, password: 'wrong-password' });
    const unknownEmail = await request(app)
      .post('/auth/login')
      .send({ email: 'ghost@test.dev', password: TEST_PASSWORD });

    for (const res of [wrongPassword, unknownEmail]) {
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    }
  });
});

describe('auth middleware', () => {
  it('rejects a missing token', async () => {
    const res = await request(app).get('/auth/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('rejects a token signed with another secret', async () => {
    const forged = jwt.sign({ role: 'ADMIN' }, 'not-the-real-secret-not-the-real-secret', {
      subject: 'someone',
    });
    const res = await request(app).get('/auth/me').set('Authorization', `Bearer ${forged}`);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_TOKEN');
  });

  it('rejects an expired token', async () => {
    const expired = jwt.sign({ role: 'USER' }, config.JWT_SECRET, {
      subject: 'someone',
      expiresIn: -10,
    });
    const res = await request(app).get('/auth/me').set('Authorization', `Bearer ${expired}`);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('TOKEN_EXPIRED');
  });

  it('rejects an unsigned (alg: none) token', async () => {
    const unsigned = jwt.sign({ role: 'ADMIN' }, '', { algorithm: 'none', subject: 'x' });
    const res = await request(app).get('/auth/me').set('Authorization', `Bearer ${unsigned}`);
    expect(res.status).toBe(401);
  });
});
