import { NotFoundError } from '@/lib/errors';
import { prisma } from '@/lib/prisma';
import type { ShowSeatStatus } from '@/generated/prisma/client';

/**
 * Seat map for one show, straight from Postgres.
 * Phase 3 puts a Redis cache in front of this (docs/ARCHITECTURE.md section 5.1).
 */
export async function getSeatMap(showId: string) {
  const show = await prisma.show.findUnique({
    where: { id: showId },
    select: {
      id: true,
      startsAt: true,
      saleStartsAt: true,
      status: true,
      event: { select: { id: true, title: true } },
      venue: { select: { id: true, name: true, city: true } },
    },
  });
  if (!show) throw new NotFoundError('Show not found');

  const showSeats = await prisma.showSeat.findMany({
    where: { showId },
    select: {
      id: true,
      pricePaise: true,
      status: true,
      seat: { select: { rowLabel: true, seatNumber: true, tier: true } },
    },
    orderBy: [{ seat: { rowLabel: 'asc' } }, { seat: { seatNumber: 'asc' } }],
  });

  const summary: Record<ShowSeatStatus, number> = { AVAILABLE: 0, HELD: 0, BOOKED: 0 };
  const seats = showSeats.map((showSeat) => {
    summary[showSeat.status] += 1;
    return {
      id: showSeat.id,
      row: showSeat.seat.rowLabel,
      number: showSeat.seat.seatNumber,
      tier: showSeat.seat.tier,
      pricePaise: showSeat.pricePaise,
      status: showSeat.status,
    };
  });

  return { show, summary, seats };
}
