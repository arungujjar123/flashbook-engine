import '../helpers/bench-mode';
import type { Server } from 'node:http';
import request from 'supertest';
import { createApp } from '@/app';
import { resetDatabase } from '../helpers/factories';

/**
 * Sanity check of the strategy experiment. The real comparison is the k6 run in load-tests/;
 * here we only prove the three correct strategies never oversell under a burst.
 */
jest.setTimeout(60_000);

let server: Server;
beforeAll(() => {
  server = createApp().listen(0);
});
afterAll(() => new Promise((resolve) => server.close(resolve)));
beforeEach(resetDatabase);

const reset = (seats: number) => request(server).post('/bench/reset').send({ seats });
const stats = async () => (await request(server).get('/bench/stats')).body;
const book = (strategy: string, seatId: number, i: number) =>
  request(server)
    .post(`/bench/${strategy}/book`)
    .send({ seatId, userRef: `u${i}` });

describe.each(['pessimistic', 'optimistic', 'redis-lua'])('%s', (strategy) => {
  it('100 parallel requests for one seat: exactly one booking', async () => {
    await reset(1);

    const responses = await Promise.all(
      Array.from({ length: 100 }, (_, i) => book(strategy, 1, i)),
    );

    expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
    expect(responses.filter((r) => r.status === 409)).toHaveLength(99);
    const { strategies, seats } = await stats();
    expect(strategies[strategy]).toEqual({ bookings: 1, seatsSold: 1, oversold: 0 });
    expect(seats).toEqual({ total: 1, booked: 1 });
  });

  it('200 requests over 10 seats: every seat sold once', async () => {
    await reset(10);

    await Promise.all(Array.from({ length: 200 }, (_, i) => book(strategy, (i % 10) + 1, i)));

    expect((await stats()).strategies[strategy]).toEqual({
      bookings: 10,
      seatsSold: 10,
      oversold: 0,
    });
  });
});

it('naive answers every request cleanly (its oversold count is what k6 measures)', async () => {
  await reset(1);

  const responses = await Promise.all(Array.from({ length: 100 }, (_, i) => book('naive', 1, i)));

  // Whether it oversells in a given run depends on timing, so only the shape is asserted.
  expect(responses.every((r) => r.status === 201 || r.status === 409)).toBe(true);
  const { naive } = (await stats()).strategies;
  expect(naive.seatsSold).toBe(1);
  expect(naive.oversold).toBe(naive.bookings - 1);
});

it('rejects unknown strategies and resets the tables', async () => {
  expect((await book('magic', 1, 0)).status).toBe(400);

  await reset(5);
  await book('pessimistic', 1, 0);
  await reset(3);
  expect(await stats()).toMatchObject({ seats: { total: 3, booked: 0 } });
});
