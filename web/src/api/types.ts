// Mirrors the API's OpenAPI spec (/openapi.json) for the parts the UI uses.

export type SeatStatus = 'AVAILABLE' | 'HELD' | 'BOOKED';
export type Tier = 'PREMIUM' | 'GOLD' | 'SILVER';

export interface Venue {
  id: string;
  name: string;
  city: string;
}

export interface EventSummary {
  id: string;
  title: string;
  description: string | null;
  durationMin: number;
}

export interface ShowSummary {
  id: string;
  startsAt: string;
  saleStartsAt: string;
  status: string;
  venue: Venue;
  availableSeats: number;
}

export interface Seat {
  id: string;
  row: string;
  number: number;
  tier: Tier;
  pricePaise: number;
  status: SeatStatus;
}

export interface SeatMap {
  show: {
    id: string;
    startsAt: string;
    saleStartsAt: string;
    status: string;
    event: { id: string; title: string };
    venue: Venue;
  };
  summary: Record<SeatStatus, number>;
  seats: Seat[];
}

export interface Page<T> {
  data: T[];
  page: { limit: number; offset: number; total: number };
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown; requestId?: string };
}
