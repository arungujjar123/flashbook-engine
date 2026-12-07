import { createMockGateway } from '@/modules/payments/mock-gateway';
import { SIGNATURE_HEADER, signPayload, verifySignature } from '@/modules/payments/signature';

const SECRET = 'unit-test-secret-1234';

describe('webhook signatures', () => {
  const body = Buffer.from('{"hello":"world"}');

  it('accepts a signature made with the same secret', () => {
    expect(verifySignature(body, signPayload(body, SECRET), SECRET)).toEqual({ ok: true });
  });

  it('rejects a changed body, a wrong secret, a stale timestamp and junk headers', () => {
    const header = signPayload(body, SECRET);
    expect(verifySignature(Buffer.from('{"hello":"there"}'), header, SECRET).ok).toBe(false);
    expect(verifySignature(body, signPayload(body, 'other-secret-12345'), SECRET).ok).toBe(false);
    expect(verifySignature(body, header, SECRET, { now: Date.now() + 10 * 60_000 }).ok).toBe(false);
    for (const junk of [undefined, '', 't=abc,v1=00', 'v1=deadbeef', 't=1,v1=zz']) {
      expect(verifySignature(body, junk, SECRET).ok).toBe(false);
    }
  });
});

describe('mock gateway', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  function gateway(overrides: { failureRate?: number; duplicateRate?: number } = {}) {
    const sent: { body: string; headers: Record<string, string> }[] = [];
    const gw = createMockGateway({
      enabled: true,
      webhookUrl: 'http://test/webhooks/payment',
      secret: SECRET,
      delayMs: 1000,
      failureRate: 0,
      duplicateRate: 0,
      random: () => 0.5,
      send: async (_url, body, headers) => void sent.push({ body, headers }),
      ...overrides,
    });
    return { gw, sent };
  }

  it('sends one signed SUCCEEDED webhook after the delay', async () => {
    const { gw, sent } = gateway();
    const { providerRef } = gw.createPayment({ bookingId: 'b1', amountPaise: 500 });

    await jest.advanceTimersByTimeAsync(999);
    expect(sent).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(1);

    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]!.body)).toEqual({
      providerRef,
      bookingId: 'b1',
      amountPaise: 500,
      status: 'SUCCEEDED',
    });
    const signature = sent[0]!.headers[SIGNATURE_HEADER];
    expect(verifySignature(Buffer.from(sent[0]!.body), signature, SECRET).ok).toBe(true);
  });

  it('can fail payments and send duplicate webhooks', async () => {
    const { gw, sent } = gateway({ failureRate: 1, duplicateRate: 1 });
    gw.createPayment({ bookingId: 'b1', amountPaise: 500 });
    await jest.advanceTimersByTimeAsync(2000);

    expect(sent).toHaveLength(2);
    expect(sent[0]!.body).toBe(sent[1]!.body);
    expect(JSON.parse(sent[0]!.body).status).toBe('FAILED');
  });
});
