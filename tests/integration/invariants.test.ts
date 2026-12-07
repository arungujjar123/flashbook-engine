import { prisma } from '@/lib/prisma';
import { findInvariantViolations } from '@/modules/invariants/invariants';
import { createShowOnSale, createUser, resetDatabase } from '../helpers/factories';

// The checker is only useful if it actually catches broken data, so break some on purpose.
beforeEach(resetDatabase);
afterAll(() => prisma.$disconnect());

it('reports nothing for a clean database', async () => {
  await createShowOnSale();
  expect(await findInvariantViolations(prisma)).toEqual([]);
});

it('catches a BOOKED seat without a booking and a HELD seat without a hold', async () => {
  const { seatIds } = await createShowOnSale();
  await prisma.showSeat.update({ where: { id: seatIds[0] }, data: { status: 'BOOKED' } });
  await prisma.showSeat.update({ where: { id: seatIds[1] }, data: { status: 'HELD' } });

  const names = (await findInvariantViolations(prisma)).map((v) => v.name);
  expect(names).toEqual(
    expect.arrayContaining(['booked_seat_without_booking', 'held_seat_without_active_hold']),
  );
});

it('catches an AVAILABLE seat that still points at an expired hold', async () => {
  const { show, seatIds } = await createShowOnSale();
  const user = await createUser();
  const hold = await prisma.hold.create({
    data: { userId: user.id, showId: show.id, status: 'EXPIRED', expiresAt: new Date() },
  });
  await prisma.showSeat.update({ where: { id: seatIds[0] }, data: { holdId: hold.id } });

  const names = (await findInvariantViolations(prisma)).map((v) => v.name);
  expect(names).toContain('available_seat_with_hold');
});
