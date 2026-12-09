import { useQuery } from '@tanstack/react-query';
import { getSeatMap } from '../api/endpoints';

export const seatMapKey = (showId: string) => ['seatMap', showId] as const;

/**
 * The seat map, refreshed every 1.5 s so other people's holds and bookings show up live.
 * The API answers unchanged maps with 304 (ETag), so most polls carry no body.
 */
export function useSeatMap(showId: string) {
  return useQuery({
    queryKey: seatMapKey(showId),
    queryFn: ({ signal }) => getSeatMap(showId, signal),
    refetchInterval: 1500,
    refetchIntervalInBackground: false,
  });
}
