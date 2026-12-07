import { NotFoundError } from '@/lib/errors';
import { logger } from '@/lib/logger';
import { luaScript } from '@/lib/lua';
import { prisma } from '@/lib/prisma';
import { redis } from '@/lib/redis';
import type { ShowSeatStatus } from '@/generated/prisma/client';

/**
 * Seat map: GET /shows/:id/seats is the most-read endpoint during a sale, so it is served from
 * Redis (docs/ARCHITECTURE.md 5.1) as two parts:
 *   - layout (show info, rows, numbers, tiers, prices): never changes while on sale, cached 10 min
 *   - status per seat: a hash updated right after every Postgres commit that changes a seat,
 *     with a short TTL as a safety net
 * A miss, or Redis being down, falls back to Postgres.
 */
const LAYOUT_TTL_SECONDS = 600;
export const STATUS_TTL_SECONDS = 30;

const layoutKey = (showId: string) => `seatmap:{${showId}}:layout`;
export const statusKey = (showId: string) => `seatmap:{${showId}}:status`;

const updateSeatMapScript = luaScript('update-seatmap');

type Layout = Awaited<ReturnType<typeof loadLayout>>;
export type CacheResult = 'HIT' | 'MISS' | 'BYPASS';

async function loadLayout(showId: string) {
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
  if (!show) return null;

  const seats = await prisma.showSeat.findMany({
    where: { showId },
    select: {
      id: true,
      pricePaise: true,
      seat: { select: { rowLabel: true, seatNumber: true, tier: true } },
    },
    orderBy: [{ seat: { rowLabel: 'asc' } }, { seat: { seatNumber: 'asc' } }],
  });

  return {
    show,
    seats: seats.map((s) => ({
      id: s.id,
      row: s.seat.rowLabel,
      number: s.seat.seatNumber,
      tier: s.seat.tier,
      pricePaise: s.pricePaise,
    })),
  };
}

async function loadStatuses(showId: string): Promise<Record<string, ShowSeatStatus>> {
  const rows = await prisma.showSeat.findMany({
    where: { showId },
    select: { id: true, status: true },
  });
  return Object.fromEntries(rows.map((row) => [row.id, row.status]));
}

function assemble(layout: Layout & object, statuses: Record<string, string>) {
  const summary: Record<ShowSeatStatus, number> = { AVAILABLE: 0, HELD: 0, BOOKED: 0 };
  const seats = layout.seats.map((seat) => {
    const status = (statuses[seat.id] ?? 'AVAILABLE') as ShowSeatStatus;
    summary[status] += 1;
    return { ...seat, status };
  });
  return { show: layout.show, summary, seats };
}

export async function getSeatMap(showId: string) {
  try {
    return await getSeatMapCached(showId);
  } catch (err) {
    if (err instanceof NotFoundError) throw err;
    logger.warn({ err, showId }, 'seat map cache unavailable; reading Postgres');
    const layout = await loadLayout(showId);
    if (!layout) throw new NotFoundError('Show not found');
    return { body: assemble(layout, await loadStatuses(showId)), cache: 'BYPASS' as CacheResult };
  }
}

async function getSeatMapCached(showId: string) {
  const [cachedLayout, cachedStatuses] = await Promise.all([
    redis.get(layoutKey(showId)),
    redis.hgetall(statusKey(showId)),
  ]);

  let cache: CacheResult = 'HIT';

  let layout: Layout | null = cachedLayout ? (JSON.parse(cachedLayout) as Layout) : null;
  if (!layout) {
    cache = 'MISS';
    layout = await loadLayout(showId);
    if (!layout) throw new NotFoundError('Show not found');
    await redis.set(layoutKey(showId), JSON.stringify(layout), 'EX', LAYOUT_TTL_SECONDS);
  }

  let statuses: Record<string, string> = cachedStatuses;
  if (Object.keys(statuses).length === 0) {
    cache = 'MISS';
    statuses = await loadStatuses(showId);
    await redis
      .multi()
      .hset(statusKey(showId), statuses)
      .expire(statusKey(showId), STATUS_TTL_SECONDS)
      .exec();
  }

  return { body: assemble(layout, statuses), cache };
}

/**
 * Writes new statuses into the cached seat map, if one exists. Never throws: the change is
 * already committed in Postgres, and the short TTL repairs a missed update.
 */
export async function updateCachedStatuses(
  showId: string,
  seatIds: string[],
  status: ShowSeatStatus,
) {
  if (seatIds.length === 0) return;
  try {
    await updateSeatMapScript(
      redis,
      [statusKey(showId)],
      seatIds.flatMap((id) => [id, status]),
    );
  } catch (err) {
    logger.warn({ err, showId }, 'failed to update cached seat map');
  }
}
