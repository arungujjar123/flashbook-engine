import { z } from 'zod';
import { loginSchema, registerSchema } from '@/modules/auth/auth.schemas';
import { createBookingSchema } from '@/modules/bookings/bookings.router';
import {
  createEventSchema,
  createShowSchema,
  createVenueSchema,
} from '@/modules/catalog/catalog.schemas';
import { createHoldSchema } from '@/modules/holds/holds.schemas';
import { webhookPayloadSchema } from '@/modules/payments/webhook.schemas';

/**
 * OpenAPI 3.1 description of the API, served at /openapi.json and rendered at /docs.
 * Request bodies are generated from the same zod schemas that validate them, so the docs
 * cannot drift from what the API accepts. Responses are described by hand.
 */

type JsonSchema = Record<string, unknown>;

/** zod -> JSON Schema 2020-12 (what OpenAPI 3.1 uses), as the client must send it. */
function body(schema: z.ZodType): JsonSchema {
  const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as JsonSchema;
  delete json.$schema;
  return tidy(json);
}

/** Drops the long regexes zod adds next to `format` (date-time, uuid, email): noise in docs. */
function tidy(node: unknown): JsonSchema {
  if (Array.isArray(node)) return node.map(tidy) as unknown as JsonSchema;
  if (!node || typeof node !== 'object') return node as JsonSchema;
  const out: JsonSchema = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'pattern' && 'format' in node) continue;
    out[key] = tidy(value);
  }
  return out;
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const uuid = { type: 'string', format: 'uuid' };
const dateTime = { type: 'string', format: 'date-time' };
const json = (schema: JsonSchema) => ({ content: { 'application/json': { schema } } });

const error = (description: string) => ({ description, ...json(ref('Error')) });
const errors = {
  400: error('Validation failed (`VALIDATION_ERROR`) or bad input'),
  401: error('Missing, invalid or expired token'),
  403: error('Authenticated, but not allowed (admin only)'),
  404: error('Not found'),
  409: error('Conflict with the current state (see `code`)'),
  422: error('`IDEMPOTENCY_KEY_REUSED`: same key, different request'),
  429: {
    description: 'Rate limited; `Retry-After` says how many seconds to wait',
    headers: { 'Retry-After': { schema: { type: 'integer' } } },
    ...json(ref('Error')),
  },
};
const pick = (...codes: (keyof typeof errors)[]) =>
  Object.fromEntries(codes.map((code) => [code, errors[code]]));

const idPath = (description: string) => ({
  name: 'id',
  in: 'path',
  required: true,
  description,
  schema: uuid,
});
const idempotencyKey = {
  name: 'Idempotency-Key',
  in: 'header',
  required: true,
  description:
    'Any unique string (8-128 of A-Z a-z 0-9 _ -), e.g. a UUID. A retry with the same key and ' +
    'body gets the stored reply (`Idempotent-Replayed: true`); while the first is still running, ' +
    '`409 REQUEST_IN_PROGRESS`.',
  schema: { type: 'string', minLength: 8, maxLength: 128 },
};
const user = [{ bearerAuth: [] }];

const schemas: Record<string, JsonSchema> = {
  Error: {
    type: 'object',
    required: ['error'],
    properties: {
      error: {
        type: 'object',
        required: ['code', 'message', 'requestId'],
        properties: {
          code: { type: 'string', examples: ['SEAT_UNAVAILABLE'] },
          message: { type: 'string' },
          details: { description: 'Extra data for some codes, e.g. `unavailableSeatIds`' },
          requestId: { type: 'string', description: 'Also in the `X-Request-Id` header' },
        },
      },
    },
  },
  AuthResponse: {
    type: 'object',
    properties: {
      token: { type: 'string', description: 'JWT; send as `Authorization: Bearer <token>`' },
      expiresIn: { type: 'integer', description: 'Seconds' },
      user: ref('User'),
    },
  },
  User: {
    type: 'object',
    properties: {
      id: uuid,
      email: { type: 'string', format: 'email' },
      role: { enum: ['USER', 'ADMIN'] },
    },
  },
  Event: {
    type: 'object',
    properties: {
      id: uuid,
      title: { type: 'string' },
      description: { type: ['string', 'null'] },
      durationMin: { type: 'integer' },
      createdAt: dateTime,
    },
  },
  ShowSummary: {
    type: 'object',
    properties: {
      id: uuid,
      startsAt: dateTime,
      saleStartsAt: dateTime,
      status: { enum: ['SCHEDULED', 'CANCELLED'] },
      venue: {
        type: 'object',
        properties: { id: uuid, name: { type: 'string' }, city: { type: 'string' } },
      },
      availableSeats: { type: 'integer' },
    },
  },
  Seat: {
    type: 'object',
    properties: {
      id: { ...uuid, description: 'Show seat id: use it in `seatIds` when holding' },
      row: { type: 'string', examples: ['A'] },
      number: { type: 'integer' },
      tier: { enum: ['PREMIUM', 'GOLD', 'SILVER'] },
      pricePaise: { type: 'integer', description: 'Price in paise (1/100 rupee)' },
      status: { enum: ['AVAILABLE', 'HELD', 'BOOKED'] },
    },
  },
  SeatMap: {
    type: 'object',
    properties: {
      show: { type: 'object', description: 'Show, event and venue details' },
      summary: {
        type: 'object',
        properties: {
          AVAILABLE: { type: 'integer' },
          HELD: { type: 'integer' },
          BOOKED: { type: 'integer' },
        },
      },
      seats: { type: 'array', items: ref('Seat') },
    },
  },
  Hold: {
    type: 'object',
    properties: {
      id: uuid,
      userId: uuid,
      showId: uuid,
      status: { enum: ['ACTIVE', 'CONVERTED', 'RELEASED', 'EXPIRED'] },
      expiresAt: dateTime,
      createdAt: dateTime,
      seats: { type: 'array', items: ref('Seat') },
    },
  },
  Booking: {
    type: 'object',
    properties: {
      id: uuid,
      status: { enum: ['PENDING_PAYMENT', 'CONFIRMED', 'EXPIRED', 'FAILED'] },
      holdId: uuid,
      showId: uuid,
      totalPaise: { type: 'integer' },
      expiresAt: { ...dateTime, description: 'Pay before this (the hold expiry)' },
      payment: {
        type: 'object',
        properties: { providerRef: { type: 'string', description: 'Gateway payment reference' } },
      },
    },
  },
  BookingListItem: {
    type: 'object',
    properties: {
      id: uuid,
      status: { enum: ['PENDING_PAYMENT', 'CONFIRMED', 'EXPIRED', 'FAILED'] },
      totalPaise: { type: 'integer' },
      createdAt: dateTime,
      show: {
        type: 'object',
        properties: {
          id: uuid,
          startsAt: dateTime,
          title: { type: 'string' },
          venue: {
            type: 'object',
            properties: { name: { type: 'string' }, city: { type: 'string' } },
          },
        },
      },
      seats: {
        type: 'array',
        items: {
          type: 'object',
          properties: { row: { type: 'string' }, number: { type: 'integer' } },
        },
      },
    },
  },
  BookingDetail: {
    type: 'object',
    properties: {
      id: uuid,
      userId: uuid,
      showId: uuid,
      holdId: uuid,
      status: { enum: ['PENDING_PAYMENT', 'CONFIRMED', 'EXPIRED', 'FAILED'] },
      totalPaise: { type: 'integer' },
      expiresAt: dateTime,
      createdAt: dateTime,
      updatedAt: dateTime,
      seats: { type: 'array', items: ref('Seat') },
      payments: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            providerRef: { type: 'string' },
            status: { enum: ['SUCCEEDED', 'FAILED', 'REFUND_PENDING'] },
            amountPaise: { type: 'integer' },
            createdAt: dateTime,
          },
        },
      },
    },
  },
};

export function buildOpenApiSpec() {
  return {
    openapi: '3.1.0',
    info: {
      title: 'FlashBook Engine API',
      version: '1.0.0',
      description:
        'Ticket booking for flash sales: thousands of buyers racing for the same seats, with zero ' +
        'double bookings.\n\n**Flow:** `GET /shows/{id}/seats` → `POST /shows/{id}/holds` (seats ' +
        'are yours for 5 minutes) → `POST /bookings` (returns a payment reference) → the payment ' +
        'webhook confirms it → `GET /bookings/{id}` shows `CONFIRMED`.\n\nTo try it: register, ' +
        'click **Authorize** and paste the token. Write endpoints need an `Idempotency-Key`.',
    },
    tags: [
      { name: 'Auth' },
      { name: 'Catalogue', description: 'Public browsing' },
      { name: 'Booking', description: 'Seat map, holds and checkout' },
      { name: 'Admin', description: 'Catalogue management (ADMIN role)' },
      { name: 'Payments' },
      { name: 'Operations' },
    ],
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      schemas,
    },
    paths: {
      '/auth/register': {
        post: {
          tags: ['Auth'],
          summary: 'Create an account',
          requestBody: { required: true, ...json(body(registerSchema)) },
          responses: {
            201: { description: 'Registered and signed in', ...json(ref('AuthResponse')) },
            ...pick(400, 429),
            409: error('`EMAIL_TAKEN`'),
          },
        },
      },
      '/auth/login': {
        post: {
          tags: ['Auth'],
          summary: 'Sign in',
          requestBody: { required: true, ...json(body(loginSchema)) },
          responses: {
            200: { description: 'Signed in', ...json(ref('AuthResponse')) },
            ...pick(400, 401, 429),
          },
        },
      },
      '/auth/me': {
        get: {
          tags: ['Auth'],
          summary: 'The signed-in user',
          security: user,
          responses: { 200: { description: 'User', ...json(ref('User')) }, ...pick(401, 404) },
        },
      },
      '/events': {
        get: {
          tags: ['Catalogue'],
          summary: 'List events',
          parameters: [
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } },
            { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0 } },
          ],
          responses: {
            200: {
              description: 'A page of events',
              ...json({
                type: 'object',
                properties: {
                  data: { type: 'array', items: ref('Event') },
                  page: {
                    type: 'object',
                    properties: {
                      limit: { type: 'integer' },
                      offset: { type: 'integer' },
                      total: { type: 'integer' },
                    },
                  },
                },
              }),
            },
            ...pick(400),
          },
        },
      },
      '/events/{id}': {
        get: {
          tags: ['Catalogue'],
          summary: 'One event',
          parameters: [idPath('Event id')],
          responses: { 200: { description: 'Event', ...json(ref('Event')) }, ...pick(400, 404) },
        },
      },
      '/events/{id}/shows': {
        get: {
          tags: ['Catalogue'],
          summary: 'Upcoming shows of an event, with available seat counts',
          parameters: [idPath('Event id')],
          responses: {
            200: {
              description: 'Shows',
              ...json({
                type: 'object',
                properties: { data: { type: 'array', items: ref('ShowSummary') } },
              }),
            },
            ...pick(400, 404),
          },
        },
      },
      '/shows/{id}/seats': {
        get: {
          tags: ['Booking'],
          summary: 'Seat map: every seat with its status and price',
          description:
            'Served from Redis. `X-Cache` is `HIT`, `MISS` or `BYPASS` (Redis down, read from ' +
            'Postgres). Supports `ETag` / `If-None-Match`.',
          parameters: [idPath('Show id')],
          responses: {
            200: {
              description: 'Seat map',
              headers: { 'X-Cache': { schema: { enum: ['HIT', 'MISS', 'BYPASS'] } } },
              ...json(ref('SeatMap')),
            },
            304: { description: 'Not modified since the given ETag' },
            ...pick(400, 404),
          },
        },
      },
      '/shows/{id}/holds': {
        post: {
          tags: ['Booking'],
          summary: 'Hold seats for 5 minutes (all or nothing)',
          description:
            'Every seat is locked or none is. If any seat is taken: `409 SEAT_UNAVAILABLE` with ' +
            '`details.unavailableSeatIds`.',
          security: user,
          parameters: [idPath('Show id'), idempotencyKey],
          requestBody: { required: true, ...json(body(createHoldSchema)) },
          responses: {
            201: { description: 'Seats held', ...json(ref('Hold')) },
            409: {
              description:
                'Seats taken (`SEAT_UNAVAILABLE`), sale not open, or the same Idempotency-Key still ' +
                'running. On `SEAT_UNAVAILABLE`, `X-Rejected-By` says which layer said no.',
              headers: { 'X-Rejected-By': { schema: { enum: ['redis', 'postgres'] } } },
              ...json(ref('Error')),
            },
            ...pick(400, 401, 404, 422, 429),
          },
        },
      },
      '/holds/{id}': {
        get: {
          tags: ['Booking'],
          summary: 'One of your holds',
          security: user,
          parameters: [idPath('Hold id')],
          responses: { 200: { description: 'Hold', ...json(ref('Hold')) }, ...pick(401, 404) },
        },
        delete: {
          tags: ['Booking'],
          summary: 'Release a hold early',
          security: user,
          parameters: [idPath('Hold id')],
          responses: {
            204: { description: 'Released; the seats are available again' },
            ...pick(401, 404, 409, 429),
          },
        },
      },
      '/bookings': {
        get: {
          tags: ['Booking'],
          summary: 'Your bookings, newest first',
          security: user,
          parameters: [
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } },
            { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0 } },
          ],
          responses: {
            200: {
              description: 'A page of bookings',
              ...json({
                type: 'object',
                properties: {
                  data: { type: 'array', items: ref('BookingListItem') },
                  page: {
                    type: 'object',
                    properties: {
                      limit: { type: 'integer' },
                      offset: { type: 'integer' },
                      total: { type: 'integer' },
                    },
                  },
                },
              }),
            },
            ...pick(400, 401),
          },
        },
        post: {
          tags: ['Booking'],
          summary: 'Check out a hold',
          description:
            'Creates a `PENDING_PAYMENT` booking and starts a payment. The payment gateway confirms it ' +
            'through the webhook; poll `GET /bookings/{id}` for `CONFIRMED`.',
          security: user,
          parameters: [idempotencyKey],
          requestBody: { required: true, ...json(body(createBookingSchema)) },
          responses: {
            201: { description: 'Booking created', ...json(ref('Booking')) },
            ...pick(400, 401, 404, 409, 422, 429),
          },
        },
      },
      '/bookings/{id}': {
        get: {
          tags: ['Booking'],
          summary: 'Booking status, seats and payments',
          security: user,
          parameters: [idPath('Booking id')],
          responses: {
            200: { description: 'Booking', ...json(ref('BookingDetail')) },
            ...pick(401, 404),
          },
        },
      },
      '/admin/venues': {
        post: {
          tags: ['Admin'],
          summary: 'Create a venue and its seats',
          security: user,
          requestBody: { required: true, ...json(body(createVenueSchema)) },
          responses: { 201: { description: 'Venue' }, ...pick(400, 401, 403) },
        },
      },
      '/admin/events': {
        post: {
          tags: ['Admin'],
          summary: 'Create an event',
          security: user,
          requestBody: { required: true, ...json(body(createEventSchema)) },
          responses: {
            201: { description: 'Event', ...json(ref('Event')) },
            ...pick(400, 401, 403),
          },
        },
      },
      '/admin/shows': {
        post: {
          tags: ['Admin'],
          summary: 'Create a show; every venue seat gets a show seat at its tier price',
          security: user,
          requestBody: { required: true, ...json(body(createShowSchema)) },
          responses: { 201: { description: 'Show' }, ...pick(400, 401, 403, 404) },
        },
      },
      '/admin/shows/{id}/reset': {
        post: {
          tags: ['Admin'],
          summary: 'Free every seat of a show (demo reset)',
          description:
            'Deletes the bookings, payments and holds of the show and makes every seat available again, ' +
            'in Postgres and Redis. Meant for the public demo show, which visitors fill up.',
          security: user,
          parameters: [idPath('Show id')],
          responses: {
            200: {
              description: 'What was freed',
              ...json({
                type: 'object',
                properties: {
                  showId: uuid,
                  seatsFreed: { type: 'integer' },
                  holdsDeleted: { type: 'integer' },
                },
              }),
            },
            ...pick(400, 401, 403, 404),
          },
        },
      },
      '/webhooks/payment': {
        post: {
          tags: ['Payments'],
          summary: 'Payment result from the gateway',
          description:
            'Signed like Stripe: `X-Flashbook-Signature: t=<unix seconds>,v1=<hex>` where v1 is ' +
            'HMAC-SHA256 of `${t}.${rawBody}` with the webhook secret; older than 5 minutes is ' +
            'rejected. Safe to deliver more than once.',
          parameters: [
            {
              name: 'X-Flashbook-Signature',
              in: 'header',
              required: true,
              schema: { type: 'string' },
            },
          ],
          requestBody: { required: true, ...json(body(webhookPayloadSchema)) },
          responses: {
            200: {
              description: 'Processed',
              ...json({
                type: 'object',
                properties: {
                  received: { const: true },
                  outcome: {
                    type: 'string',
                    examples: ['CONFIRMED', 'DUPLICATE', 'PAYMENT_FAILED', 'REFUND_HOLD_ENDED'],
                  },
                },
              }),
            },
            ...pick(400),
            401: error('`INVALID_SIGNATURE`'),
          },
        },
      },
      '/health': {
        get: {
          tags: ['Operations'],
          summary: 'Postgres and Redis checks',
          responses: {
            200: { description: 'All up' },
            503: { description: 'A dependency is down' },
          },
        },
      },
      '/metrics': {
        get: {
          tags: ['Operations'],
          summary: 'Prometheus metrics (bearer token if METRICS_TOKEN is set)',
          responses: {
            200: { description: 'Prometheus text format', content: { 'text/plain': {} } },
            ...pick(401),
          },
        },
      },
    },
  };
}
