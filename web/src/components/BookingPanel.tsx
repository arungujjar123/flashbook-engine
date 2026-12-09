import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../api/client';
import { createBooking, createHold, getHold, releaseHold } from '../api/endpoints';
import type { Seat } from '../api/types';
import { currentDemoEmail } from '../auth/demoUsers';
import { useBooking } from '../hooks/useBooking';
import type { FlowState } from '../hooks/useBookingFlow';
import { seatMapKey } from '../hooks/useSeatMap';
import { formatRupees } from '../lib';
import { Countdown } from './Countdown';
import { ErrorNotice } from './ErrorNotice';
import { StatusBadge } from './StatusBadge';

export const MAX_SEATS = 10;

interface Props {
  showId: string;
  selected: Seat[];
  flow: FlowState;
  setFlow: (next: FlowState) => void;
  clearSelection: () => void;
  /** Drops seats from the selection, e.g. those someone else took first. */
  deselect: (seatIds: string[]) => void;
}

const seatLabel = (s: { row: string; number: number }) => `${s.row}${s.number}`;

const Card = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
    <h2 className="text-sm font-semibold tracking-wider text-slate-400 uppercase">{title}</h2>
    {children}
  </section>
);

const Button = ({
  variant = 'primary',
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost' }) => (
  <button
    type="button"
    {...props}
    className={`w-full rounded-lg px-4 py-2.5 font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${
      variant === 'primary'
        ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
        : 'border border-slate-700 text-slate-200 hover:bg-slate-800'
    }`}
  />
);

export function BookingPanel({ showId, selected, flow, setFlow, clearSelection, deselect }: Props) {
  const queryClient = useQueryClient();
  const refreshSeatMap = () => queryClient.invalidateQueries({ queryKey: seatMapKey(showId) });
  const [notice, setNotice] = useState<string | null>(null);

  const hold = useQuery({
    queryKey: ['hold', flow.holdId],
    queryFn: () => getHold(flow.holdId!),
    enabled: !!flow.holdId && !flow.bookingId,
    refetchInterval: 5000,
  });
  const booking = useBooking(flow.bookingId ?? null);

  const holdMutation = useMutation({
    mutationFn: () =>
      createHold(
        showId,
        selected.map((s) => s.id),
      ),
    onSuccess: (created) => {
      queryClient.setQueryData(['hold', created.id], created);
      setFlow({ holdId: created.id });
      clearSelection();
      setNotice(null);
      void refreshSeatMap();
    },
    onError: (err) => {
      // Someone else got there first: drop their seats so the visitor can try the rest.
      const taken =
        err instanceof ApiError
          ? (err.details as { unavailableSeatIds?: string[] } | undefined)
          : undefined;
      if (taken?.unavailableSeatIds?.length) deselect(taken.unavailableSeatIds);
      void refreshSeatMap();
    },
  });

  const payMutation = useMutation({
    mutationFn: () => createBooking(flow.holdId!),
    onSuccess: (created) => setFlow({ holdId: flow.holdId, bookingId: created.id }),
  });

  const releaseMutation = useMutation({
    mutationFn: () => releaseHold(flow.holdId!),
    onSettled: () => {
      setFlow({});
      setNotice('Hold released: the seats are available again.');
      void refreshSeatMap();
    },
  });

  const startOver = useCallback(() => {
    setFlow({});
    holdMutation.reset();
    payMutation.reset();
  }, [setFlow, holdMutation, payMutation]);

  const onExpire = useCallback(() => {
    if (flow.bookingId) return;
    setFlow({});
    setNotice('Your hold expired after 5 minutes, so the seats went back on sale.');
    void queryClient.invalidateQueries({ queryKey: seatMapKey(showId) });
  }, [flow.bookingId, setFlow, queryClient, showId]);

  // A hold that ended elsewhere (expired by the worker, released in another tab).
  useEffect(() => {
    if (hold.data && hold.data.status !== 'ACTIVE' && !flow.bookingId) onExpire();
    if (hold.error instanceof ApiError && hold.error.status === 404) setFlow({});
  }, [hold.data, hold.error, flow.bookingId, onExpire, setFlow]);

  // Booked: show the result.
  if (flow.bookingId) {
    const b = booking.data;
    // Seats join the booking on confirmation; until then they are the hold's.
    const heldSeats = queryClient.getQueryData<{ seats: { row: string; number: number }[] }>([
      'hold',
      flow.holdId,
    ])?.seats;
    const seats = b?.seats.length ? b.seats : (heldSeats ?? []);
    return (
      <Card title="Your booking">
        {booking.error && <ErrorNotice error={booking.error} />}
        {!b ? (
          <p className="text-slate-400">Loading booking…</p>
        ) : (
          <>
            <div className="flex items-center justify-between">
              <StatusBadge status={b.status} />
              <span className="text-lg font-semibold text-white">{formatRupees(b.totalPaise)}</span>
            </div>
            {seats.length > 0 && b.status !== 'EXPIRED' && b.status !== 'FAILED' && (
              <p className="text-slate-300">Seats {seats.map(seatLabel).join(', ')}</p>
            )}
            {b.status === 'PENDING_PAYMENT' && (
              <p className="text-sm text-slate-400">
                The mock payment gateway calls the webhook in about 2 seconds; this page checks the
                booking every second until it settles.
              </p>
            )}
            {b.status === 'CONFIRMED' && (
              <p className="text-sm text-emerald-300">
                Paid. The webhook was verified (HMAC), the seats are now BOOKED and can never be
                held again.
              </p>
            )}
            {(b.status === 'FAILED' || b.status === 'EXPIRED') && (
              <p className="text-sm text-slate-300">The seats went back on sale.</p>
            )}
            {b.payments[0] && (
              <p className="font-mono text-xs text-slate-500">
                payment {b.payments[0].providerRef}
              </p>
            )}
            {b.status !== 'PENDING_PAYMENT' && (
              <div className="space-y-2">
                <Button onClick={startOver}>Book more seats</Button>
                <Link
                  to="/me"
                  className="block text-center text-sm text-emerald-400 hover:underline"
                >
                  My bookings
                </Link>
              </div>
            )}
          </>
        )}
      </Card>
    );
  }

  // Held: pay or release before the countdown ends.
  if (flow.holdId) {
    const h = hold.data;
    return (
      <Card title="Seats held for you">
        {!h ? (
          hold.error ? (
            <ErrorNotice error={hold.error} />
          ) : (
            <p className="text-slate-400">Loading hold…</p>
          )
        ) : (
          <>
            <div className="flex items-end justify-between">
              <div>
                <p className="text-xs text-slate-400">Time left to pay</p>
                <Countdown until={h.expiresAt} onExpire={onExpire} />
              </div>
              <span className="text-lg font-semibold text-white">{formatRupees(h.totalPaise)}</span>
            </div>
            <p className="text-slate-300">Seats {h.seats.map(seatLabel).join(', ')}</p>
            <p className="text-sm text-slate-400">
              Nobody else can take these seats now. Unpaid, they go back on sale when the timer runs
              out.
            </p>
            <ErrorNotice error={payMutation.error ?? releaseMutation.error} />
            <div className="space-y-2">
              <Button
                onClick={() => payMutation.mutate()}
                disabled={payMutation.isPending || releaseMutation.isPending}
              >
                {payMutation.isPending ? 'Starting payment…' : `Pay ${formatRupees(h.totalPaise)}`}
              </Button>
              <Button
                variant="ghost"
                onClick={() => releaseMutation.mutate()}
                disabled={payMutation.isPending || releaseMutation.isPending}
              >
                Release seats
              </Button>
            </div>
          </>
        )}
      </Card>
    );
  }

  // Choosing seats.
  const total = selected.reduce((sum, s) => sum + s.pricePaise, 0);
  return (
    <Card title="Choose seats">
      {notice && (
        <p className="rounded-lg bg-slate-800 px-3 py-2 text-sm text-slate-200">{notice}</p>
      )}
      {selected.length === 0 ? (
        <p className="text-slate-400">Click available seats on the map, up to {MAX_SEATS}.</p>
      ) : (
        <>
          <ul className="flex flex-wrap gap-1.5">
            {selected.map((s) => (
              <li
                key={s.id}
                className="rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-sm text-emerald-300"
              >
                {seatLabel(s)}
              </li>
            ))}
          </ul>
          <p className="flex justify-between text-slate-300">
            <span>
              {selected.length} seat{selected.length > 1 ? 's' : ''}
            </span>
            <span className="font-semibold text-white">{formatRupees(total)}</span>
          </p>
        </>
      )}
      <ErrorNotice error={holdMutation.error} />
      <Button
        onClick={() => holdMutation.mutate()}
        disabled={selected.length === 0 || holdMutation.isPending}
      >
        {holdMutation.isPending ? 'Holding…' : 'Hold seats for 5 minutes'}
      </Button>
      <p className="text-xs text-slate-500">
        Booking as {currentDemoEmail()} (a seeded demo account).
      </p>
    </Card>
  );
}
