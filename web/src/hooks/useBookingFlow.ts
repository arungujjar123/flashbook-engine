import { useCallback, useEffect, useState } from 'react';

/** The visitor's current hold and booking for a show, kept across reloads. */
export interface FlowState {
  holdId?: string;
  bookingId?: string;
}

const key = (showId: string) => `flashbook.flow.${showId}`;

function read(showId: string): FlowState {
  try {
    return JSON.parse(localStorage.getItem(key(showId)) ?? '{}') as FlowState;
  } catch {
    return {};
  }
}

export function useBookingFlow(showId: string) {
  const [state, setState] = useState<FlowState>(() => read(showId));

  useEffect(() => setState(read(showId)), [showId]);

  const update = useCallback(
    (next: FlowState) => {
      setState(next);
      if (next.holdId || next.bookingId) localStorage.setItem(key(showId), JSON.stringify(next));
      else localStorage.removeItem(key(showId));
    },
    [showId],
  );

  return [state, update] as const;
}
