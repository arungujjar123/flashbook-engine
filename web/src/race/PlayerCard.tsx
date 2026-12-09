import type { RaceResult } from './runRace';

const shortId = (id: string | null | undefined) => (id ? `${id.slice(0, 8)}…` : '–');

export function PlayerCard({
  label,
  email,
  seat,
  result,
}: {
  label: string;
  email: string;
  seat: string;
  result?: RaceResult;
}) {
  const won = result && result.status === 201;
  const border = !result
    ? 'border-slate-800'
    : won
      ? 'border-emerald-500/60'
      : 'border-rose-500/60';

  return (
    <div className={`space-y-3 rounded-2xl border bg-slate-900/60 p-5 transition ${border}`}>
      <div className="flex items-center justify-between">
        <p className="font-semibold text-white">{label}</p>
        <p className="font-mono text-xs text-slate-400">{email}</p>
      </div>
      <p className="text-sm text-slate-400">
        Wants seat <span className="font-mono text-slate-200">{seat}</span>
      </p>

      {!result ? (
        <p className="text-3xl text-slate-600">…</p>
      ) : (
        <>
          <p className={`text-2xl font-bold ${won ? 'text-emerald-400' : 'text-rose-400'}`}>
            {won ? '✅ ' : '❌ '}
            {result.status || 'ERR'}{' '}
            {won ? (result.replayed ? 'Replayed' : 'Seat held') : result.code}
          </p>
          {!won && result.message && <p className="text-sm text-slate-300">{result.message}</p>}
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
            <dt className="text-slate-500">Latency</dt>
            <dd className="font-mono text-slate-200">{result.latencyMs} ms</dd>
            {won && (
              <>
                <dt className="text-slate-500">Hold</dt>
                <dd className="font-mono text-slate-200">{shortId(result.holdId)}</dd>
              </>
            )}
            {result.rejectedBy && (
              <>
                <dt className="text-slate-500">Stopped by</dt>
                <dd className="font-mono text-slate-200">{result.rejectedBy}</dd>
              </>
            )}
            {result.replayed && (
              <>
                <dt className="text-slate-500">Idempotent-Replayed</dt>
                <dd className="font-mono text-slate-200">true</dd>
              </>
            )}
            <dt className="text-slate-500">Request id</dt>
            <dd className="font-mono text-slate-200">{shortId(result.requestId)}</dd>
          </dl>
        </>
      )}
    </div>
  );
}
