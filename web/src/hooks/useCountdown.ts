import { useEffect, useState } from 'react';

/** Seconds left until `until` (ISO time), ticking every second; 0 once it has passed. */
export function useCountdown(until: string | null | undefined): number {
  const target = until ? new Date(until).getTime() : 0;
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!target) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [target]);

  return target ? Math.max(0, Math.ceil((target - now) / 1000)) : 0;
}

export const formatSeconds = (s: number) =>
  `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
