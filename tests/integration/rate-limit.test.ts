import '../helpers/strict-rate-limits';
import request from 'supertest';
import { createApp } from '@/app';
import { redis } from '@/lib/redis';
import { createShowOnSale, createUser, resetDatabase } from '../helpers/factories';

jest.setTimeout(20_000);

const app = createApp();

beforeEach(resetDatabase);
afterEach(() => jest.restoreAllMocks());

const hold = (auth: string, showId: string, seatId: string) =>
  request(app)
    .post(`/shows/${showId}/holds`)
    .set('Authorization', auth)
    .set('Idempotency-Key', crypto.randomUUID())
    .send({ seatIds: [seatId] });

const login = () =>
  request(app).post('/auth/login').send({ email: 'nobody@test.dev', password: 'wrong-password' });

it('limits booking writes per user (3 per window here) with 429 and Retry-After', async () => {
  const { show, seatIds } = await createShowOnSale();
  const [alice, bob] = await Promise.all([createUser(), createUser()]);

  const statuses = [];
  for (const seatId of seatIds.slice(0, 4))
    statuses.push((await hold(alice.auth, show.id, seatId)).status);
  expect(statuses).toEqual([201, 201, 201, 429]);

  const limited = await hold(alice.auth, show.id, seatIds[5]!);
  expect(limited.body.error.code).toBe('RATE_LIMITED');
  expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
  expect(Number(limited.headers['retry-after'])).toBeLessThanOrEqual(2);

  // Another user is not affected.
  expect((await hold(bob.auth, show.id, seatIds[6]!)).status).toBe(201);
});

it('lets the user in again once the window has passed', async () => {
  const { show, seatIds } = await createShowOnSale();
  const alice = await createUser();
  for (const seatId of seatIds.slice(0, 3)) await hold(alice.auth, show.id, seatId);
  expect((await hold(alice.auth, show.id, seatIds[3]!)).status).toBe(429);

  await new Promise((resolve) => setTimeout(resolve, 2100));

  expect((await hold(alice.auth, show.id, seatIds[4]!)).status).toBe(201);
});

it('limits login attempts per IP to slow down password guessing', async () => {
  const statuses = [];
  for (let i = 0; i < 4; i++) statuses.push((await login()).status);
  expect(statuses).toEqual([401, 401, 401, 429]);
});

it('allows requests when Redis is down (fails open)', async () => {
  const down = () => Promise.reject(new Error('connect ECONNREFUSED'));
  jest.spyOn(redis, 'evalsha').mockImplementation(down);
  jest.spyOn(redis, 'eval').mockImplementation(down);

  const statuses = [];
  for (let i = 0; i < 5; i++) statuses.push((await login()).status);
  expect(statuses.every((s) => s === 401)).toBe(true);
});
