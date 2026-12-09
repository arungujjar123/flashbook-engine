import { useQuery } from '@tanstack/react-query';
import { getEvents, getShows } from '../api/endpoints';

/**
 * The show the demo books into: the one starting last, which the seed puts a year ahead so it
 * never goes stale (seed shows that start tomorrow stop taking holds once they begin).
 */
export function useDemoShow() {
  return useQuery({
    queryKey: ['demoShow'],
    queryFn: async () => {
      const events = await getEvents();
      const event = events.data[0];
      if (!event) return null;
      const shows = (await getShows(event.id)).data;
      const show = [...shows].sort((a, b) => b.startsAt.localeCompare(a.startsAt))[0];
      return show ? { event, show } : null;
    },
    staleTime: 5 * 60_000,
  });
}
