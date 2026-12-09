import { request } from './client';
import type { EventSummary, Page, SeatMap, ShowSummary } from './types';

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
