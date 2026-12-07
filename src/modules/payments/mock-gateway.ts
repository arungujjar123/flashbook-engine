import { randomUUID } from 'node:crypto';
import { config } from '@/config';
import { logger } from '@/lib/logger';
import { SIGNATURE_HEADER, signPayload } from './signature';
import type { WebhookPayload } from './webhook.schemas';

/**
 * Stand-in for a real payment provider. `createPayment` returns a reference straight away and
 * later "confirms" the payment by calling our webhook, signed like a real provider would.
 * It can be told to fail payments, delay them, or send the same webhook twice, which are
 * exactly the cases the webhook handler must survive.
 *
 * Timers live in this process, so a restart loses pending webhooks; fine for a mock.
 */
export type MockGatewayOptions = {
  enabled: boolean;
  webhookUrl: string;
  secret: string;
  delayMs: number;
  failureRate: number;
  duplicateRate: number;
  random?: () => number;
  send?: (url: string, body: string, headers: Record<string, string>) => Promise<void>;
};

async function httpSend(url: string, body: string, headers: Record<string, string>) {
  const res = await fetch(url, { method: 'POST', body, headers });
  if (!res.ok) throw new Error(`webhook responded ${res.status}`);
}

export function createMockGateway(options: MockGatewayOptions) {
  const random = options.random ?? Math.random;
  const send = options.send ?? httpSend;

  async function deliver(payload: WebhookPayload) {
    const body = JSON.stringify(payload);
    const headers = {
      'content-type': 'application/json',
      [SIGNATURE_HEADER]: signPayload(body, options.secret),
    };
    try {
      await send(options.webhookUrl, body, headers);
    } catch (err) {
      logger.error({ err, providerRef: payload.providerRef }, 'mock gateway: webhook failed');
    }
  }

  return {
    createPayment(input: { bookingId: string; amountPaise: number }) {
      const providerRef = `pay_${randomUUID().replaceAll('-', '')}`;
      if (!options.enabled) return { providerRef };

      const payload: WebhookPayload = {
        providerRef,
        bookingId: input.bookingId,
        amountPaise: input.amountPaise,
        status: random() < options.failureRate ? 'FAILED' : 'SUCCEEDED',
      };
      const copies = random() < options.duplicateRate ? 2 : 1;
      for (let i = 0; i < copies; i++) {
        setTimeout(() => void deliver(payload), options.delayMs + i * 50).unref();
      }
      return { providerRef };
    },
  };
}

export type PaymentGateway = ReturnType<typeof createMockGateway>;

export const paymentGateway: PaymentGateway = createMockGateway({
  enabled: config.MOCK_GATEWAY_ENABLED,
  webhookUrl: `${config.PUBLIC_BASE_URL ?? `http://localhost:${config.PORT}`}/webhooks/payment`,
  secret: config.PAYMENT_WEBHOOK_SECRET,
  delayMs: config.MOCK_GATEWAY_DELAY_MS,
  failureRate: config.MOCK_GATEWAY_FAILURE_RATE,
  duplicateRate: config.MOCK_GATEWAY_DUPLICATE_RATE,
});
