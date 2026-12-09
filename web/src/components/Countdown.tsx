import { useEffect } from 'react';
import { formatSeconds, useCountdown } from '../hooks/useCountdown';

/** mm:ss until the hold expires; turns red in the last minute. */
export function Countdown({ until, onExpire }: { until: string; onExpire?: () => void }) {
  const left = useCountdown(until);
  useEffect(() => {
    if (left === 0) onExpire?.();
  }, [left, onExpire]);
  return (
    <span
      className={`font-mono text-3xl font-semibold tabular-nums ${left <= 60 ? 'text-rose-400' : 'text-white'}`}
    >
      {formatSeconds(left)}
    </span>
  );
}
