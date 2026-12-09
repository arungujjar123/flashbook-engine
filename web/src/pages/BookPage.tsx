import { Navigate, useParams } from 'react-router';
import { ErrorNotice } from '../components/ErrorNotice';
import { Legend } from '../components/Legend';
import { SeatGrid } from '../components/SeatGrid';
import { useDemoShow } from '../hooks/useDemoShow';
import { useSeatMap } from '../hooks/useSeatMap';
import { formatShowTime } from '../lib';

/** /book without a show id goes to the demo show. */
export function BookRedirect() {
  const demo = useDemoShow();
  if (demo.isPending) return <p className="text-slate-400">Loading shows…</p>;
  if (demo.error) return <ErrorNotice error={demo.error} />;
  if (!demo.data)
    return <p className="text-slate-400">No shows yet. Run the seed to create one.</p>;
  return <Navigate to={`/book/${demo.data.show.id}`} replace />;
}

export function BookPage() {
  const { showId = '' } = useParams();
  const seatMap = useSeatMap(showId);

  if (seatMap.isPending) return <p className="text-slate-400">Loading seat map…</p>;
  if (seatMap.error && !seatMap.data) return <ErrorNotice error={seatMap.error} />;

  const { show, summary, seats } = seatMap.data!;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">{show.event.title}</h1>
          <p className="text-slate-400">
            {show.venue.name}, {show.venue.city} · {formatShowTime(show.startsAt)}
          </p>
        </div>
        <dl className="flex gap-6 text-sm">
          {(['AVAILABLE', 'HELD', 'BOOKED'] as const).map((status) => (
            <div key={status} className="text-right">
              <dt className="text-slate-400 capitalize">{status.toLowerCase()}</dt>
              <dd className="text-xl font-semibold text-white tabular-nums">{summary[status]}</dd>
            </div>
          ))}
        </dl>
      </div>

      <div className="rounded-2xl border border-slate-800 bg-slate-900/40 p-6">
        <SeatGrid seats={seats} />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <Legend />
        <p className="text-xs text-slate-500">
          Live: refreshed every 1.5 s{seatMap.isFetching ? ' ·' : ''}
          {seatMap.error ? ' · last refresh failed, retrying' : ''}
        </p>
      </div>
    </div>
  );
}
