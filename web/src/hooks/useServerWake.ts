import { useEffect, useState } from 'react';
import { ApiError } from '../api/client';
import { getHealth } from '../api/endpoints';

export type WakeState = 'checking' | 'waking' | 'awake';

/**
 * On the free plan the server sleeps after 15 idle minutes and takes up to a minute to start.
 * Pings /health until it answers, and reports "waking" if that takes more than a moment.
 */
export function useServerWake(): WakeState {
  const [state, setState] = useState<WakeState>('checking');

  useEffect(() => {
    const controller = new AbortController();
    const slow = setTimeout(() => setState((s) => (s === 'checking' ? 'waking' : s)), 1500);

    (async () => {
      while (!controller.signal.aborted) {
        try {
          await getHealth(controller.signal);
          break;
        } catch (err) {
          // 503 means the server is up but a dependency is not: that still counts as awake.
          if (err instanceof ApiError && err.status === 503) break;
          if (controller.signal.aborted) return;
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
      if (!controller.signal.aborted) setState('awake');
    })();

    return () => {
      clearTimeout(slow);
      controller.abort();
    };
  }, []);

  return state;
}
