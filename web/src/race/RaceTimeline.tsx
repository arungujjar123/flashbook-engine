import type { RaceResult } from './runRace';

/** One bar per request: how long it took, on a shared scale. */
export function RaceTimeline({ results }: { results: RaceResult[] }) {
  const max = Math.max(1, ...results.map((r) => r.finishedAtMs));
  return (
    <div className="space-y-2">
      {results.map((r, i) => (
        <div key={i} className="flex items-center gap-3 text-sm">
          <span className="w-6 font-semibold text-slate-300">{r.player}</span>
          <div className="h-3 flex-1 rounded-full bg-slate-800">
            <div
              className={`h-3 rounded-full ${r.status === 201 ? 'bg-emerald-500' : 'bg-rose-500'}`}
              style={{ width: `${Math.max(3, (r.finishedAtMs / max) * 100)}%` }}
            />
          </div>
          <span className="w-16 text-right font-mono text-slate-400">{r.finishedAtMs} ms</span>
        </div>
      ))}
    </div>
  );
}
