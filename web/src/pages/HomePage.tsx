import { Link } from 'react-router';
import { useDemoShow } from '../hooks/useDemoShow';
import { formatShowTime } from '../lib';

export function HomePage() {
  const demo = useDemoShow();

  return (
    <div className="space-y-12">
      <section className="max-w-3xl space-y-5">
        <p className="text-sm font-medium tracking-widest text-emerald-400 uppercase">
          Flash-sale ticket booking
        </p>
        <h1 className="text-4xl font-bold tracking-tight text-white sm:text-5xl">
          Thousands race for the same seats.{' '}
          <span className="text-emerald-400">Each one sells once.</span>
        </h1>
        <p className="text-lg text-slate-300">
          FlashBook Engine is a booking backend built for the first seconds of a big sale. Seats are
          locked atomically in Redis, confirmed by a conditional update in Postgres and guarded by a
          unique constraint, so no seat is ever sold twice. Unpaid holds expire on their own,
          payments arrive as signed webhooks, and every write is safe to retry.
        </p>
        <div className="flex flex-wrap gap-3">
          <Link
            to="/book"
            className="rounded-lg bg-emerald-500 px-5 py-2.5 font-semibold text-slate-950 hover:bg-emerald-400"
          >
            Book seats
          </Link>
          <Link
            to="/race"
            className="rounded-lg border border-emerald-500/60 px-5 py-2.5 font-semibold text-emerald-300 hover:bg-emerald-500/10"
          >
            🏁 Race demo
          </Link>
          <Link
            to="/how-it-works"
            className="rounded-lg border border-slate-700 px-5 py-2.5 font-semibold hover:bg-slate-900"
          >
            How it works
          </Link>
          <a
            href="/docs"
            className="rounded-lg border border-slate-700 px-5 py-2.5 font-semibold hover:bg-slate-900"
          >
            Try the API
          </a>
        </div>
      </section>

      <section className="grid gap-4 sm:grid-cols-3">
        {[
          ['0 double bookings', '2,000 virtual users racing for 100 seats under k6, every run.'],
          [
            '~1 ms rejections',
            'Losers are turned away by a Redis Lua script before touching Postgres.',
          ],
          [
            '5-minute holds',
            'Unpaid seats come back by themselves through delayed jobs and a sweep.',
          ],
        ].map(([title, text]) => (
          <div key={title} className="rounded-xl border border-slate-800 bg-slate-900/50 p-5">
            <p className="text-lg font-semibold text-white">{title}</p>
            <p className="mt-1 text-sm text-slate-400">{text}</p>
          </div>
        ))}
      </section>

      {demo.data && (
        <p className="text-sm text-slate-400">
          Demo show: <span className="text-slate-200">{demo.data.event.title}</span> at{' '}
          {demo.data.show.venue.name}, {formatShowTime(demo.data.show.startsAt)}.
        </p>
      )}
    </div>
  );
}
