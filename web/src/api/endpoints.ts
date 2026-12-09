import { currentDemoEmail, getDemoSession } from '../auth/demoUsers';
import { ApiError, type RequestOptions, request } from './client';
import type {
  BookingCreated,
  BookingDetail,
  BookingListItem,
  EventSummary,
  Hold,
  Page,
  SeatMap,
  ShowSummary,
} from './types';

export const login = async (email: string, password: string) =>
  (await request<{ token: string }>('/auth/login', { method: 'POST', body: { email, password } }))
    .data;

export const getEvents = async () => (await request<Page<EventSummary>>('/events')).data;

export const getShows = async (eventId: string) =>
  (await request<Page<ShowSummary>>(`/events/${eventId}/shows`)).data;

export const getSeatMap = async (showId: string, signal?: AbortSignal) =>
  (await request<SeatMap>(`/shows/${showId}/seats`, { signal, cache: 'no-cache' })).data;

export const getHealth = async (signal?: AbortSignal) =>
  (await request<{ status: string }>('/health', { signal, cache: 'no-store' })).data;

/**
 * A request as this browser's demo user. A 401 (token expired early) logs in again once; a
 * network failure is retried once with the same Idempotency-Key, so a write that did reach the
 * server is replayed rather than repeated.
 */
async function asUser<T>(
  path: string,
  options: Omit<RequestOptions, 'token'> = {},
  email = currentDemoEmail(),
) {
  const send = async (forceRefresh: boolean) => {
    const { token } = await getDemoSession(email, { forceRefresh });
    return request<T>(path, { ...options, token });
  };
  try {
    return await send(false);
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    if (err.status === 401) return send(true);
    if (err.status === 0 && options.method !== 'GET') return send(false);
    throw err;
  }
}

export const createHold = async (showId: string, seatIds: string[]) =>
  (
    await asUser<Hold>(`/shows/${showId}/holds`, {
      method: 'POST',
      body: { seatIds },
      idempotencyKey: crypto.randomUUID(),
    })
  ).data;

export const getHold = async (holdId: string) => (await asUser<Hold>(`/holds/${holdId}`)).data;

export const releaseHold = async (holdId: string, email?: string) => {
  await asUser<void>(`/holds/${holdId}`, { method: 'DELETE' }, email);
};

export const createBooking = async (holdId: string) =>
  (
    await asUser<BookingCreated>('/bookings', {
      method: 'POST',
      body: { holdId },
      idempotencyKey: crypto.randomUUID(),
    })
  ).data;

export const getBooking = async (bookingId: string) =>
  (await asUser<BookingDetail>(`/bookings/${bookingId}`)).data;

export const listMyBookings = async () =>
  (await asUser<Page<BookingListItem>>('/bookings?limit=50')).data;
