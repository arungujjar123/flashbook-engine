import { memo, useMemo } from 'react';
import type { Seat, Tier } from '../api/types';
import { formatRupees } from '../lib';

const AVAILABLE: Record<Tier, string> = {
  PREMIUM: 'bg-violet-500 hover:bg-violet-400',
  GOLD: 'bg-amber-500 hover:bg-amber-400',
  SILVER: 'bg-sky-500 hover:bg-sky-400',
};

interface Props {
  seats: Seat[];
  selected?: ReadonlySet<string>;
  /** Seats in the visitor's own hold or booking. */
  mine?: ReadonlySet<string>;
  onToggle?: (seat: Seat) => void;
}

function seatClass(seat: Seat, isSelected: boolean, isMine: boolean) {
  if (isSelected) return 'bg-emerald-400 ring-2 ring-emerald-200 scale-110';
  if (isMine && seat.status !== 'AVAILABLE') return 'bg-emerald-500 ring-2 ring-white';
  if (seat.status === 'HELD') return 'bg-white ring-2 ring-white/60 animate-pulse';
  if (seat.status === 'BOOKED') return 'bg-slate-700';
  return AVAILABLE[seat.tier];
}

/** Rows A–T, one button per seat, coloured by status (available seats by tier). */
export const SeatGrid = memo(function SeatGrid({ seats, selected, mine, onToggle }: Props) {
  const rows = useMemo(() => {
    const byRow = new Map<string, Seat[]>();
    for (const seat of seats) {
      const row = byRow.get(seat.row) ?? [];
      row.push(seat);
      byRow.set(seat.row, row);
    }
    for (const row of byRow.values()) row.sort((a, b) => a.number - b.number);
    return [...byRow.entries()];
  }, [seats]);

  return (
    <div className="overflow-x-auto">
      <div className="mx-auto w-max">
        <div className="mx-auto mb-6 h-2 w-3/4 rounded-full bg-gradient-to-r from-transparent via-slate-300 to-transparent opacity-70" />
        <p className="mb-4 text-center text-xs tracking-[0.3em] text-slate-400 uppercase">Screen</p>
        <div className="space-y-1.5">
          {rows.map(([label, rowSeats]) => (
            <div key={label} className="flex items-center gap-1.5">
              <span className="w-5 text-right font-mono text-xs text-slate-500">{label}</span>
              {rowSeats.map((seat) => {
                const isSelected = selected?.has(seat.id) ?? false;
                const clickable = !!onToggle && (seat.status === 'AVAILABLE' || isSelected);
                return (
                  <button
                    key={seat.id}
                    type="button"
                    disabled={!clickable}
                    onClick={() => onToggle?.(seat)}
                    title={`${seat.row}${seat.number} · ${seat.tier.toLowerCase()} · ${formatRupees(seat.pricePaise)} · ${seat.status.toLowerCase()}`}
                    aria-label={`Seat ${seat.row}${seat.number}, ${seat.status.toLowerCase()}`}
                    aria-pressed={isSelected}
                    className={`h-4 w-4 rounded-sm transition duration-300 sm:h-5 sm:w-5 ${seatClass(seat, isSelected, mine?.has(seat.id) ?? false)} ${
                      clickable ? 'cursor-pointer' : 'cursor-default'
                    } ${seat.number === 13 ? 'ml-3' : ''}`}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
});
