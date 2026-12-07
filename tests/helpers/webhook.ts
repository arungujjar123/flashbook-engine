import request from 'supertest';
import type { Express } from 'express';
import { config } from '@/config';
import { SIGNATURE_HEADER, signPayload } from '@/modules/payments/signature';
import type { WebhookPayload } from '@/modules/payments/webhook.schemas';

/** Sends a payment webhook signed the way the gateway signs it (or with overrides for tests). */
export function sendWebhook(
  app: Express,
  payload: WebhookPayload,
  {
    secret = config.PAYMENT_WEBHOOK_SECRET,
    timestamp,
  }: { secret?: string; timestamp?: number } = {},
) {
  const body = JSON.stringify(payload);
  return request(app)
    .post('/webhooks/payment')
    .set('Content-Type', 'application/json')
    .set(SIGNATURE_HEADER, signPayload(body, secret, timestamp))
    .send(body);
}
