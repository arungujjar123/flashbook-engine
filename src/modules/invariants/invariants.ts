import type { PrismaClient } from '@/generated/prisma/client';

/**
 * Rules the data must always satisfy. Each query returns the rows that BREAK its rule, so a
 * healthy database returns zero rows for every one. Run after tests and load tests
 * (`npm run check:invariants`) to prove that no seat was sold twice or left stuck.
 */
export const INVARIANTS: { name: string; description: string; sql: string }[] = [
  {
    name: 'seat_sold_twice',
    description: 'A show seat appears in more than one booking',
    sql: `SELECT show_seat_id, COUNT(*) AS bookings
          FROM booking_seats GROUP BY show_seat_id HAVING COUNT(*) > 1`,
  },
  {
    name: 'booked_seat_without_booking',
    description: 'A BOOKED seat has no booking_seats row',
    sql: `SELECT s.id FROM show_seats s
          LEFT JOIN booking_seats bs ON bs.show_seat_id = s.id
          WHERE s.status = 'BOOKED' AND bs.show_seat_id IS NULL`,
  },
  {
    name: 'booking_seat_not_booked',
    description: 'A seat in a booking is not BOOKED',
    sql: `SELECT bs.show_seat_id, s.status FROM booking_seats bs
          JOIN show_seats s ON s.id = bs.show_seat_id
          WHERE s.status <> 'BOOKED'`,
  },
  {
    name: 'booking_seat_on_unconfirmed_booking',
    description: 'Seats are attached to a booking that is not CONFIRMED',
    sql: `SELECT b.id, b.status FROM bookings b
          JOIN booking_seats bs ON bs.booking_id = b.id
          WHERE b.status <> 'CONFIRMED' GROUP BY b.id, b.status`,
  },
  {
    name: 'booking_seat_wrong_show',
    description: 'A booking contains a seat from a different show',
    sql: `SELECT bs.booking_id, bs.show_seat_id FROM booking_seats bs
          JOIN bookings b ON b.id = bs.booking_id
          JOIN show_seats s ON s.id = bs.show_seat_id
          WHERE s.show_id <> b.show_id`,
  },
  {
    name: 'held_seat_without_active_hold',
    description: 'A HELD seat does not belong to an ACTIVE hold of the same show',
    sql: `SELECT s.id, h.status AS hold_status FROM show_seats s
          LEFT JOIN holds h ON h.id = s.hold_id
          WHERE s.status = 'HELD'
            AND (h.id IS NULL OR h.status <> 'ACTIVE' OR h.show_id <> s.show_id)`,
  },
  {
    name: 'available_seat_with_hold',
    description: 'An AVAILABLE seat still points at a hold',
    sql: `SELECT id, hold_id FROM show_seats WHERE status = 'AVAILABLE' AND hold_id IS NOT NULL`,
  },
  {
    name: 'active_hold_without_seats',
    description: 'An ACTIVE hold holds no seats',
    sql: `SELECT h.id FROM holds h
          WHERE h.status = 'ACTIVE'
            AND NOT EXISTS (SELECT 1 FROM show_seats s WHERE s.hold_id = h.id AND s.status = 'HELD')`,
  },
  {
    name: 'confirmed_booking_without_seats',
    description: 'A CONFIRMED booking has no seats',
    sql: `SELECT b.id FROM bookings b
          WHERE b.status = 'CONFIRMED'
            AND NOT EXISTS (SELECT 1 FROM booking_seats bs WHERE bs.booking_id = b.id)`,
  },
  {
    name: 'confirmed_booking_hold_not_converted',
    description: 'A CONFIRMED booking whose hold is not CONVERTED',
    sql: `SELECT b.id, h.status FROM bookings b JOIN holds h ON h.id = b.hold_id
          WHERE b.status = 'CONFIRMED' AND h.status <> 'CONVERTED'`,
  },
  {
    name: 'confirmed_booking_without_payment',
    description: 'A CONFIRMED booking has no SUCCEEDED payment',
    sql: `SELECT b.id FROM bookings b
          WHERE b.status = 'CONFIRMED'
            AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.booking_id = b.id AND p.status = 'SUCCEEDED')`,
  },
  {
    name: 'successful_payment_on_unconfirmed_booking',
    description: 'Money was kept for a booking that is not CONFIRMED (should be REFUND_PENDING)',
    sql: `SELECT p.id, b.status FROM payments p JOIN bookings b ON b.id = p.booking_id
          WHERE p.status = 'SUCCEEDED' AND b.status <> 'CONFIRMED'`,
  },
  {
    name: 'confirmed_booking_total_mismatch',
    description: "A CONFIRMED booking's total differs from the price of its seats",
    sql: `SELECT b.id, b.total_paise, SUM(s.price_paise) AS seats_paise FROM bookings b
          JOIN booking_seats bs ON bs.booking_id = b.id
          JOIN show_seats s ON s.id = bs.show_seat_id
          WHERE b.status = 'CONFIRMED'
          GROUP BY b.id, b.total_paise HAVING b.total_paise <> SUM(s.price_paise)`,
  },
];

export type InvariantViolation = { name: string; description: string; rows: unknown[] };

export async function findInvariantViolations(prisma: PrismaClient): Promise<InvariantViolation[]> {
  const violations: InvariantViolation[] = [];
  for (const invariant of INVARIANTS) {
    // Fixed SQL from the list above, never user input.
    const rows = await prisma.$queryRawUnsafe<unknown[]>(`${invariant.sql} LIMIT 20`);
    if (rows.length > 0) violations.push({ ...invariant, rows });
  }
  return violations;
}
