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

export type HoldStatus = 'ACTIVE' | 'CONVERTED' | 'RELEASED' | 'EXPIRED';
export type BookingStatus = 'PENDING_PAYMENT' | 'CONFIRMED' | 'EXPIRED' | 'FAILED';

export interface Hold {
  id: string;
  showId: string;
  status: HoldStatus;
  expiresAt: string;
  createdAt: string;
  seats: (Omit<Seat, 'status'> & { status: SeatStatus })[];
  totalPaise: number;
}

export interface BookingCreated {
  id: string;
  status: BookingStatus;
  holdId: string;
  showId: string;
  totalPaise: number;
  expiresAt: string;
  payment: { providerRef: string };
}

export interface BookingDetail {
  id: string;
  showId: string;
  holdId: string;
  status: BookingStatus;
  totalPaise: number;
  expiresAt: string;
  createdAt: string;
  seats: Omit<Seat, 'status'>[];
  payments: {
    providerRef: string;
    status: 'SUCCEEDED' | 'FAILED' | 'REFUND_PENDING';
    amountPaise: number;
  }[];
}

export interface BookingListItem {
  id: string;
  status: BookingStatus;
  totalPaise: number;
  createdAt: string;
  show: { id: string; startsAt: string; title: string; venue: { name: string; city: string } };
  seats: { row: string; number: number }[];
}
