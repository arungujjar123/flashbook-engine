import { ConflictError, NotFoundError } from '@/lib/errors';
import { prisma } from '@/lib/prisma';
import { TX_OPTIONS, lockHold } from '@/lib/tx';
import { type PaymentGateway, paymentGateway } from '@/modules/payments/mock-gateway';

/**
 * Checkout (docs/ARCHITECTURE.md 5.3): turns an ACTIVE, unexpired hold into a booking that waits
 * for payment, then asks the gateway for a payment. The hold row is locked for the whole
 * transaction, so checkout cannot race with release, expiry or the payment webhook.
 */
export async function createBooking(
  userId: string,
  holdId: string,
  gateway: PaymentGateway = paymentGateway,
) {
  const booking = await prisma.$transaction(async (tx) => {
    const hold = await lockHold(tx, holdId);
    if (!hold || hold.userId !== userId) throw new NotFoundError('Hold not found');
    if (hold.status !== 'ACTIVE') {
      throw new ConflictError('HOLD_NOT_ACTIVE', `Hold is already ${hold.status.toLowerCase()}`);
    }
    if (hold.expiresAt <= new Date()) {
      throw new ConflictError('HOLD_EXPIRED', 'Hold has expired; please select seats again');
    }

    const existing = await tx.booking.findUnique({ where: { holdId }, select: { id: true } });
    if (existing) {
      throw new ConflictError('BOOKING_EXISTS', 'A booking already exists for this hold', {
        bookingId: existing.id,
      });
    }

    const total = await tx.showSeat.aggregate({
      where: { holdId, status: 'HELD' },
      _sum: { pricePaise: true },
    });

    const created = await tx.booking.create({
      data: { userId, showId: hold.showId, holdId, totalPaise: total._sum.pricePaise ?? 0 },
    });
    return { ...created, expiresAt: hold.expiresAt };
  }, TX_OPTIONS);

  // Outside the transaction: never hold row locks while talking to an external service.
  const payment = gateway.createPayment({ bookingId: booking.id, amountPaise: booking.totalPaise });

  return {
    id: booking.id,
    status: booking.status,
    holdId: booking.holdId,
    showId: booking.showId,
    totalPaise: booking.totalPaise,
    /** Pay before this; it is the hold's expiry. */
    expiresAt: booking.expiresAt,
    payment: { providerRef: payment.providerRef },
  };
}

export async function getBookingForUser(userId: string, bookingId: string) {
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    select: {
      id: true,
      userId: true,
      showId: true,
      holdId: true,
      status: true,
      totalPaise: true,
      createdAt: true,
      updatedAt: true,
      hold: { select: { expiresAt: true } },
      bookingSeats: {
        select: {
          showSeat: {
            select: {
              id: true,
              pricePaise: true,
              seat: { select: { rowLabel: true, seatNumber: true, tier: true } },
            },
          },
        },
      },
      payments: {
        select: { providerRef: true, status: true, amountPaise: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
      },
    },
  });
  if (!booking || booking.userId !== userId) throw new NotFoundError('Booking not found');

  const { hold, bookingSeats, ...rest } = booking;
  return {
    ...rest,
    expiresAt: hold.expiresAt,
    seats: bookingSeats
      .map(({ showSeat: s }) => ({
        id: s.id,
        row: s.seat.rowLabel,
        number: s.seat.seatNumber,
        tier: s.seat.tier,
        pricePaise: s.pricePaise,
      }))
      .sort((a, b) => a.row.localeCompare(b.row) || a.number - b.number),
  };
}

/** The user's bookings, newest first, each with its show and seats (for "My bookings"). */
export async function listBookingsForUser(userId: string, limit: number, offset: number) {
  const where = { userId };
  const [rows, total] = await prisma.$transaction([
    prisma.booking.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: limit,
      skip: offset,
      select: {
        id: true,
        status: true,
        totalPaise: true,
        createdAt: true,
        show: {
          select: {
            id: true,
            startsAt: true,
            event: { select: { title: true } },
            venue: { select: { name: true, city: true } },
          },
        },
        // Seats move to booking_seats on confirmation; until then they are the hold's.
        bookingSeats: {
          select: {
            showSeat: { select: { seat: { select: { rowLabel: true, seatNumber: true } } } },
          },
        },
        hold: {
          select: {
            showSeats: { select: { seat: { select: { rowLabel: true, seatNumber: true } } } },
          },
        },
      },
    }),
    prisma.booking.count({ where }),
  ]);

  const data = rows.map(({ bookingSeats, hold, show, ...rest }) => ({
    ...rest,
    show: {
      id: show.id,
      startsAt: show.startsAt,
      title: show.event.title,
      venue: show.venue,
    },
    seats: (bookingSeats.length ? bookingSeats.map((b) => b.showSeat) : hold.showSeats)
      .map(({ seat }) => ({ row: seat.rowLabel, number: seat.seatNumber }))
      .sort((a, b) => a.row.localeCompare(b.row) || a.number - b.number),
  }));
  return { data, page: { limit, offset, total } };
}
