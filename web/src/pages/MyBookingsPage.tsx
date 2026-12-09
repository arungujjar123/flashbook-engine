import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { listMyBookings } from '../api/endpoints';
import { currentDemoEmail } from '../auth/demoUsers';
import { ErrorNotice } from '../components/ErrorNotice';
import { StatusBadge } from '../components/StatusBadge';
import { formatRupees, formatShowTime } from '../lib';

export function MyBookingsPage() {
  const bookings = useQuery({
    queryKey: ['myBookings'],
    queryFn: listMyBookings,
    refetchInterval: 5000,
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">My bookings</h1>
        <p className="text-slate-400">As {currentDemoEmail()}, newest first.</p>
      </div>

      {bookings.isPending && <p className="text-slate-400">Loading…</p>}
      <ErrorNotice error={bookings.error} />

      {bookings.data?.data.length === 0 && (
        <p className="text-slate-400">
          No bookings yet.{' '}
          <Link to="/book" className="text-emerald-400 hover:underline">
            Pick some seats
          </Link>
          .
        </p>
      )}

      <ul className="space-y-3">
        {bookings.data?.data.map((b) => (
          <li
            key={b.id}
            className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800 bg-slate-900/50 px-5 py-4"
          >
            <div className="space-y-1">
              <p className="font-semibold text-white">{b.show.title}</p>
              <p className="text-sm text-slate-400">
                {b.show.venue.name} · {formatShowTime(b.show.startsAt)}
              </p>
              <p className="text-sm text-slate-300">
                {b.seats.length > 0
                  ? `Seats ${b.seats.map((s) => `${s.row}${s.number}`).join(', ')}`
                  : 'Seats released'}
              </p>
            </div>
            <div className="space-y-1 text-right">
              <StatusBadge status={b.status} />
              <p className="font-semibold text-white">{formatRupees(b.totalPaise)}</p>
              <p className="text-xs text-slate-500">booked {formatShowTime(b.createdAt)}</p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
