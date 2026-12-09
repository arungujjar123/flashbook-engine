import { useQuery } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';
import { Navigate, useParams } from 'react-router';
import { getHold } from '../api/endpoints';
import type { Seat } from '../api/types';
import { BookingPanel, MAX_SEATS } from '../components/BookingPanel';
import { ErrorNotice } from '../components/ErrorNotice';
import { Legend } from '../components/Legend';
import { SeatGrid } from '../components/SeatGrid';
import { useBooking } from '../hooks/useBooking';
import { useBookingFlow } from '../hooks/useBookingFlow';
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
  const [flow, setFlow] = useBookingFlow(showId);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());

  // Same queries as the panel; React Query shares them.
  const hold = useQuery({
    queryKey: ['hold', flow.holdId],
    queryFn: () => getHold(flow.holdId!),
    enabled: !!flow.holdId && !flow.bookingId,
  });
  const booking = useBooking(flow.bookingId ?? null);

  const mine = useMemo(
    () => new Set((booking.data?.seats ?? hold.data?.seats ?? []).map((s) => s.id)),
    [booking.data, hold.data],
  );

  const choosing = !flow.holdId && !flow.bookingId;
  const onToggle = useCallback(
    (seat: Seat) =>
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(seat.id)) next.delete(seat.id);
        else if (next.size < MAX_SEATS) next.add(seat.id);
        return next;
      }),
    [],
  );
  const deselect = useCallback(
    (ids: string[]) =>
      setSelectedIds((prev) => new Set([...prev].filter((id) => !ids.includes(id)))),
    [],
  );
  const clearSelection = useCallback(() => setSelectedIds(new Set()), []);

  const seats = seatMap.data?.seats;
  // A selected seat someone else just took drops out of the selection.
  const selected = useMemo(
    () => (seats ?? []).filter((s) => selectedIds.has(s.id) && s.status === 'AVAILABLE'),
    [seats, selectedIds],
  );
  const selectedSet = useMemo(() => new Set(selected.map((s) => s.id)), [selected]);

  if (seatMap.isPending) return <p className="text-slate-400">Loading seat map…</p>;
  if (seatMap.error && !seatMap.data) return <ErrorNotice error={seatMap.error} />;

  const { show, summary } = seatMap.data!;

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

      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <div className="space-y-4">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/40 p-6">
            <SeatGrid
              seats={seats!}
              selected={selectedSet}
              mine={mine}
              onToggle={choosing ? onToggle : undefined}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <Legend />
            <p className="text-xs text-slate-500">
              Live: refreshed every 1.5 s{seatMap.error ? ' · last refresh failed, retrying' : ''}
            </p>
          </div>
        </div>

        <aside className="lg:sticky lg:top-6 lg:self-start">
          <BookingPanel
            showId={showId}
            selected={selected}
            flow={flow}
            setFlow={setFlow}
            clearSelection={clearSelection}
            deselect={deselect}
          />
        </aside>
      </div>
    </div>
  );
}
