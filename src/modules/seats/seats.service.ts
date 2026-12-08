import { createHash } from 'node:crypto';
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

/**
 * Load-test finding (load-tests/README.md): at sale start the cache is cold, and every request
 * missed at once and went to Postgres; at ~150 req/s the API never recovered. Each request
 * also re-parsed the 40 KB layout and re-serialised the whole map. So:
 *   - concurrent requests for the same show share one build (single flight); a request that
 *     joins sees data read a few milliseconds before it arrived, which a seat map tolerates
 *     (the hold itself is the authority on availability)
 *   - the built map is serialised once, with its ETag, for everyone sharing it
 *   - the parsed layout is also kept in memory, briefly, since it does not change on sale
 * Sequential requests still read the latest statuses from Redis every time.
 */
const LOCAL_LAYOUT_TTL_MS = 60_000;
const LOCAL_LAYOUT_MAX_SHOWS = 1000;
const localLayouts = new Map<string, { layout: Layout & object; expiresAt: number }>();
const inFlight = new Map<string, Promise<SeatMapResponse>>();

export type SeatMapResponse = { json: string; etag: string; cache: CacheResult };

export function getSeatMap(showId: string): Promise<SeatMapResponse> {
  let pending = inFlight.get(showId);
  if (!pending) {
    pending = buildSeatMap(showId).finally(() => inFlight.delete(showId));
    inFlight.set(showId, pending);
  }
  return pending;
}

async function buildSeatMap(showId: string): Promise<SeatMapResponse> {
  const { body, cache } = await readSeatMap(showId);
  const json = JSON.stringify(body);
  const hash = createHash('sha1').update(json).digest('base64url');
  return { json, etag: `W/"${Buffer.byteLength(json).toString(16)}-${hash}"`, cache };
}

async function readSeatMap(showId: string) {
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

function rememberLayout(showId: string, layout: Layout & object) {
  if (localLayouts.size >= LOCAL_LAYOUT_MAX_SHOWS) {
    const oldest = localLayouts.keys().next().value;
    if (oldest !== undefined) localLayouts.delete(oldest);
  }
  localLayouts.set(showId, { layout, expiresAt: Date.now() + LOCAL_LAYOUT_TTL_MS });
}

async function getSeatMapCached(showId: string) {
  const local = localLayouts.get(showId);
  const localLayout = local && local.expiresAt > Date.now() ? local.layout : null;

  const [cachedLayout, cachedStatuses] = await Promise.all([
    localLayout ? null : redis.get(layoutKey(showId)),
    redis.hgetall(statusKey(showId)),
  ]);

  let cache: CacheResult = 'HIT';

  let layout: Layout | null =
    localLayout ?? (cachedLayout ? (JSON.parse(cachedLayout) as Layout) : null);
  if (!layout) {
    cache = 'MISS';
    layout = await loadLayout(showId);
    if (!layout) throw new NotFoundError('Show not found');
    await redis.set(layoutKey(showId), JSON.stringify(layout), 'EX', LAYOUT_TTL_SECONDS);
  }
  if (!localLayout) rememberLayout(showId, layout);

  let statuses: Record<string, string> = cachedStatuses;
  if (Object.keys(statuses).length === 0) {
    cache = 'MISS';
    statuses = await loadStatuses(showId);
    // Empty when the show's seats are gone: HSET with no fields is an error, and there is
    // nothing to cache anyway.
    if (Object.keys(statuses).length > 0) {
      await redis
        .multi()
        .hset(statusKey(showId), statuses)
        .expire(statusKey(showId), STATUS_TTL_SECONDS)
        .exec();
    }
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
