import { BadRequestError, NotFoundError } from '@/lib/errors';
import { prisma } from '@/lib/prisma';
import type { SeatTier } from '@/generated/prisma/client';
import type { CreateEventInput, CreateShowInput, CreateVenueInput } from './catalog.schemas';

function countByTier(seats: { tier: SeatTier }[]) {
  const counts: Partial<Record<SeatTier, number>> = {};
  for (const { tier } of seats) counts[tier] = (counts[tier] ?? 0) + 1;
  return counts;
}

export async function createVenue(input: CreateVenueInput) {
  const seats = input.rows.flatMap((row) =>
    Array.from({ length: row.seatCount }, (_, i) => ({
      rowLabel: row.label,
      seatNumber: i + 1,
      tier: row.tier,
    })),
  );

  const venue = await prisma.$transaction(async (tx) => {
    const created = await tx.venue.create({ data: { name: input.name, city: input.city } });
    await tx.seat.createMany({ data: seats.map((seat) => ({ ...seat, venueId: created.id })) });
    return created;
  });

  return { ...venue, totalSeats: seats.length, seatsByTier: countByTier(seats) };
}

export function createEvent(input: CreateEventInput) {
  return prisma.event.create({ data: input });
}

/** Creates a show and bulk-inserts one AVAILABLE show_seat per venue seat, in one transaction. */
export async function createShow(input: CreateShowInput) {
  return prisma.$transaction(async (tx) => {
    const [event, venue] = await Promise.all([
      tx.event.findUnique({ where: { id: input.eventId }, select: { id: true } }),
      tx.venue.findUnique({
        where: { id: input.venueId },
        select: { id: true, seats: { select: { id: true, tier: true } } },
      }),
    ]);
    if (!event) throw new NotFoundError('Event not found');
    if (!venue) throw new NotFoundError('Venue not found');

    const tiers = [...new Set(venue.seats.map((seat) => seat.tier))];
    const missing = tiers.filter((tier) => input.pricesPaise[tier] === undefined);
    if (missing.length > 0) {
      throw new BadRequestError(
        'MISSING_TIER_PRICE',
        `Price required for tiers: ${missing.join(', ')}`,
        { missingTiers: missing },
      );
    }

    const show = await tx.show.create({
      data: {
        eventId: input.eventId,
        venueId: input.venueId,
        startsAt: input.startsAt,
        saleStartsAt: input.saleStartsAt ?? new Date(),
      },
    });

    await tx.showSeat.createMany({
      data: venue.seats.map((seat) => ({
        showId: show.id,
        seatId: seat.id,
        pricePaise: input.pricesPaise[seat.tier]!,
      })),
    });

    return { ...show, totalSeats: venue.seats.length };
  });
}

export async function listEvents(limit: number, offset: number) {
  const [data, total] = await prisma.$transaction([
    prisma.event.findMany({
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: limit,
      skip: offset,
    }),
    prisma.event.count(),
  ]);
  return { data, page: { limit, offset, total } };
}

export async function getEvent(id: string) {
  const event = await prisma.event.findUnique({ where: { id } });
  if (!event) throw new NotFoundError('Event not found');
  return event;
}

/** Upcoming, non-cancelled shows of an event, each with its count of available seats. */
export async function listUpcomingShows(eventId: string) {
  await getEvent(eventId);

  const shows = await prisma.show.findMany({
    where: { eventId, status: 'SCHEDULED', startsAt: { gt: new Date() } },
    orderBy: { startsAt: 'asc' },
    select: {
      id: true,
      startsAt: true,
      saleStartsAt: true,
      status: true,
      venue: { select: { id: true, name: true, city: true } },
    },
  });

  const available = await prisma.showSeat.groupBy({
    by: ['showId'],
    where: { showId: { in: shows.map((show) => show.id) }, status: 'AVAILABLE' },
    _count: { _all: true },
  });
  const availableByShow = new Map(available.map((row) => [row.showId, row._count._all]));

  return {
    data: shows.map((show) => ({ ...show, availableSeats: availableByShow.get(show.id) ?? 0 })),
  };
}
