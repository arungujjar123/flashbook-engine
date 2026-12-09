import { useQuery } from '@tanstack/react-query';
import { getBooking } from '../api/endpoints';

const TERMINAL = new Set(['CONFIRMED', 'EXPIRED', 'FAILED']);

/** A booking, polled every second until the payment webhook settles it. */
export function useBooking(bookingId: string | null) {
  return useQuery({
    queryKey: ['booking', bookingId],
    queryFn: () => getBooking(bookingId!),
    enabled: !!bookingId,
    refetchInterval: (query) =>
      query.state.data && TERMINAL.has(query.state.data.status) ? false : 1000,
  });
}
