import express, { Router } from 'express';
import { config } from '@/config';
import { BadRequestError, UnauthorizedError } from '@/lib/errors';
import { SIGNATURE_HEADER, verifySignature } from './signature';
import { webhookPayloadSchema } from './webhook.schemas';
import { processPaymentWebhook } from './webhook.service';

/**
 * Mounted at /webhooks, before the global JSON parser: the signature is computed over the exact
 * bytes the gateway sent, so this route needs the raw body.
 */
export const webhooksRouter = Router();

webhooksRouter.post(
  '/payment',
  express.raw({ type: 'application/json', limit: '20kb' }),
  async (req, res) => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);

    const check = verifySignature(
      rawBody,
      req.header(SIGNATURE_HEADER),
      config.PAYMENT_WEBHOOK_SECRET,
    );
    if (!check.ok) {
      req.log.warn({ reason: check.reason }, 'rejected payment webhook');
      throw new UnauthorizedError('Invalid webhook signature', 'INVALID_SIGNATURE');
    }

    let json: unknown;
    try {
      json = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new BadRequestError('INVALID_JSON', 'Request body is not valid JSON');
    }
    const payload = webhookPayloadSchema.parse(json);

    const outcome = await processPaymentWebhook(payload);
    req.log.info(
      { providerRef: payload.providerRef, bookingId: payload.bookingId, outcome },
      'payment webhook',
    );
    res.json({ received: true, outcome });
  },
);
