import { getDemoSession } from '../auth/demoUsers';

export type Player = 'A' | 'B';

export interface RacePlan {
  player: Player;
  email: string;
  seatId: string;
  idempotencyKey: string;
}

export interface RaceResult {
  player: Player;
  email: string;
  seatId: string;
  status: number;
  code?: string;
  message?: string;
  holdId?: string;
  expiresAt?: string;
  /** From the request starting to the reply arriving, as the browser saw it. */
  latencyMs: number;
  /** When the reply arrived, relative to the race start. */
  finishedAtMs: number;
  requestId: string | null;
  replayed: boolean;
  rejectedBy: 'redis' | 'postgres' | null;
  retryAfterSeconds: number | null;
}

/**
 * Fires every request in the same tick and measures each. Tokens are fetched first (logins are
 * rate limited and slow), so the requests themselves leave the browser together.
 */
export async function runRace(showId: string, plans: RacePlan[]) {
  const tokens = await Promise.all(plans.map((p) => getDemoSession(p.email).then((s) => s.token)));

  const t0 = performance.now();
  const results = await Promise.all(
    plans.map(async (plan, i): Promise<RaceResult> => {
      const start = performance.now();
      let res: Response;
      try {
        res = await fetch(`/shows/${showId}/holds`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${tokens[i]}`,
            'idempotency-key': plan.idempotencyKey,
          },
          body: JSON.stringify({ seatIds: [plan.seatId] }),
        });
      } catch {
        const now = performance.now();
        return {
          ...base(plan),
          status: 0,
          code: 'NETWORK_ERROR',
          message: 'Could not reach the server',
          latencyMs: Math.round(now - start),
          finishedAtMs: Math.round(now - t0),
        };
      }
      const body = (await res.json().catch(() => ({}))) as {
        id?: string;
        expiresAt?: string;
        error?: { code?: string; message?: string; requestId?: string };
      };
      const now = performance.now();
      const rejectedBy = res.headers.get('x-rejected-by');
      const retryAfter = Number(res.headers.get('retry-after'));
      return {
        ...base(plan),
        status: res.status,
        code: body.error?.code,
        message: body.error?.message,
        holdId: res.ok ? body.id : undefined,
        expiresAt: res.ok ? body.expiresAt : undefined,
        latencyMs: Math.round(now - start),
        finishedAtMs: Math.round(now - t0),
        requestId: res.headers.get('x-request-id') ?? body.error?.requestId ?? null,
        replayed: res.headers.get('idempotent-replayed') === 'true',
        rejectedBy: rejectedBy === 'redis' || rejectedBy === 'postgres' ? rejectedBy : null,
        retryAfterSeconds: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
      };
    }),
  );
  return { results, totalMs: Math.round(performance.now() - t0) };
}

const base = (plan: RacePlan) => ({
  player: plan.player,
  email: plan.email,
  seatId: plan.seatId,
  requestId: null,
  replayed: false,
  rejectedBy: null,
  retryAfterSeconds: null,
});
