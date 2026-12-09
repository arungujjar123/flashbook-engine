import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { releaseHold } from '../api/endpoints';
import type { Seat } from '../api/types';
import { demoEmail } from '../auth/demoUsers';
import { ErrorNotice } from '../components/ErrorNotice';
import { Legend } from '../components/Legend';
import { SeatGrid } from '../components/SeatGrid';
import { useDemoShow } from '../hooks/useDemoShow';
import { seatMapKey, useSeatMap } from '../hooks/useSeatMap';
import { PlayerCard } from '../race/PlayerCard';
import { RaceTimeline } from '../race/RaceTimeline';
import { type RacePlan, type RaceResult, runRace } from '../race/runRace';

type Mode = 'same' | 'different' | 'double';

const MODES: { id: Mode; label: string; proves: string }[] = [
  { id: 'same', label: 'Same seat', proves: 'Two users, one seat, same moment: exactly one wins.' },
  {
    id: 'different',
    label: 'Different seats',
    proves: 'Locks are per seat: neighbours never block each other.',
  },
  {
    id: 'double',
    label: 'Double click',
    proves: 'One user sends the same request twice: only one hold.',
  },
];

const AUTO_RELEASE_SECONDS = 30;
const PLAYER_A = demoEmail(1);
const PLAYER_B = demoEmail(2);
const label = (s: Seat | undefined) => (s ? `${s.row}${s.number}` : '–');

function explain(mode: Mode, results: RaceResult[]): string {
  const wins = results.filter((r) => r.status === 201);
  const limited = results.find((r) => r.status === 429);
  if (results.every((r) => r.status === 0))
    return 'The server could not be reached. Check that it is running and race again.';
  if (limited) {
    return `Rate limited: the demo allows a few races a minute. Try again in ${limited.retryAfterSeconds ?? 60} s.`;
  }
  if (mode === 'same') {
    if (wins.length === 1) {
      const loser = results.find((r) => r.status !== 201);
      const where =
        loser?.rejectedBy === 'postgres'
          ? 'Redis let both through this time, so Postgres made the call: its conditional UPDATE only flips a seat that is still AVAILABLE, and the loser changed nothing.'
          : 'The Redis Lua script locks a seat atomically, so only one request could place the lock; the other was turned away in Redis without touching Postgres.';
      return `Both requests reached the server together; Player ${wins[0]!.player} got the seat. ${where}`;
    }
    if (wins.length === 0)
      return 'Nobody won: the seat was already taken before the race. Pick a free seat and race again.';
    return 'Both won? That would be a double booking. It should never happen; please report it.';
  }
  if (mode === 'different') {
    return wins.length === 2
      ? 'Both won: each seat has its own lock, so requests for different seats never wait for each other.'
      : 'One seat was already taken. Pick two free seats and race again.';
  }
  const replay = results.find((r) => r.replayed);
  const inProgress = results.find((r) => r.code === 'REQUEST_IN_PROGRESS');
  if (wins.length >= 1 && (replay || inProgress)) {
    return replay
      ? 'One hold was created. The second click carried the same Idempotency-Key, so the server replayed the first reply (Idempotent-Replayed: true) instead of acting twice.'
      : 'One hold was created. The second click arrived while the first was still running with the same Idempotency-Key, so it was answered 409 REQUEST_IN_PROGRESS instead of acting twice.';
  }
  return 'The seat was already taken. Pick a free seat and try again.';
}

export function RacePage() {
  const demo = useDemoShow();
  const showId = demo.data?.show.id ?? '';
  const seatMap = useSeatMap(showId);
  const queryClient = useQueryClient();

  const [mode, setMode] = useState<Mode>('same');
  const [seatId, setSeatId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<RaceResult[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [releaseIn, setReleaseIn] = useState<number | null>(null);
  const winnersRef = useRef<RaceResult[]>([]);

  const seats = useMemo(() => seatMap.data?.seats ?? [], [seatMap.data]);
  const byId = useMemo(() => new Map(seats.map((s) => [s.id, s])), [seats]);
  const free = useMemo(() => seats.filter((s) => s.status === 'AVAILABLE'), [seats]);

  // Player B's seat in "different seats" mode: the next free seat in the same row.
  const neighbour = useMemo(() => {
    const seat = seatId ? byId.get(seatId) : undefined;
    if (!seat) return undefined;
    return (
      free.find((s) => s.row === seat.row && s.number === seat.number + 1) ??
      free.find((s) => s.row === seat.row && s.id !== seat.id) ??
      free.find((s) => s.id !== seat.id)
    );
  }, [seatId, byId, free]);

  const pickRandom = useCallback(() => {
    const seat = free[Math.floor(Math.random() * free.length)];
    if (seat) setSeatId(seat.id);
  }, [free]);

  // Start with a random free seat once the map has loaded.
  useEffect(() => {
    if (!seatId && free.length > 0) pickRandom();
  }, [seatId, free.length, pickRandom]);

  const release = useCallback(async () => {
    const winners = winnersRef.current;
    winnersRef.current = [];
    setReleaseIn(null);
    await Promise.allSettled(winners.map((w) => releaseHold(w.holdId!, w.email)));
    void queryClient.invalidateQueries({ queryKey: seatMapKey(showId) });
  }, [queryClient, showId]);

  // Winning holds are released after 30 s so the demo show does not fill up.
  useEffect(() => {
    if (releaseIn === null) return;
    if (releaseIn <= 0) {
      void release();
      return;
    }
    const t = setTimeout(() => setReleaseIn((s) => (s === null ? null : s - 1)), 1000);
    return () => clearTimeout(t);
  }, [releaseIn, release]);

  // Leaving the page releases too.
  useEffect(() => () => void release(), [release]);

  const race = async () => {
    if (!seatId) return;
    await release();
    setRunning(true);
    setResults(null);
    setError(null);

    const key = crypto.randomUUID();
    const plans: RacePlan[] =
      mode === 'same'
        ? [
            { player: 'A', email: PLAYER_A, seatId, idempotencyKey: crypto.randomUUID() },
            { player: 'B', email: PLAYER_B, seatId, idempotencyKey: crypto.randomUUID() },
          ]
        : mode === 'different'
          ? [
              { player: 'A', email: PLAYER_A, seatId, idempotencyKey: crypto.randomUUID() },
              {
                player: 'B',
                email: PLAYER_B,
                seatId: neighbour?.id ?? seatId,
                idempotencyKey: crypto.randomUUID(),
              },
            ]
          : [
              { player: 'A', email: PLAYER_A, seatId, idempotencyKey: key },
              { player: 'B', email: PLAYER_A, seatId, idempotencyKey: key },
            ];

    try {
      const { results } = await runRace(showId, plans);
      setResults(results);
      // A replayed reply points at the same hold: release it once.
      const seen = new Set<string>();
      winnersRef.current = results.filter(
        (r) => r.holdId && !seen.has(r.holdId) && seen.add(r.holdId),
      );
      if (winnersRef.current.length > 0) setReleaseIn(AUTO_RELEASE_SECONDS);
      void queryClient.invalidateQueries({ queryKey: seatMapKey(showId) });
    } catch (err) {
      setError(err);
    } finally {
      setRunning(false);
    }
  };

  const seatA = seatId ? byId.get(seatId) : undefined;
  const seatB = mode === 'different' ? neighbour : seatA;
  const nameA = 'Player A';
  const nameB = mode === 'double' ? 'Player A, 2nd click' : 'Player B';
  const won = useMemo(
    () => new Set((results ?? []).filter((r) => r.status === 201).map((r) => r.seatId)),
    [results],
  );
  const target = useMemo(
    () => new Set([seatA?.id, seatB?.id].filter(Boolean) as string[]),
    [seatA, seatB],
  );

  if (demo.error) return <ErrorNotice error={demo.error} />;

  return (
    <div className="space-y-8">
      <div className="max-w-3xl space-y-2">
        <h1 className="text-3xl font-bold text-white">Race demo</h1>
        <p className="text-slate-300">
          Two demo users send <span className="font-mono">POST /shows/:id/holds</span> at the same
          instant. Pick a seat, pick a mode, press Race, and watch the backend decide.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/40 p-6">
          {seatMap.data ? (
            <SeatGrid
              seats={seats}
              selected={results ? undefined : target}
              mine={won}
              onToggle={(s) => setSeatId(s.id)}
            />
          ) : (
            <p className="text-slate-400">Loading seat map…</p>
          )}
          <Legend />
        </div>

        <div className="space-y-5">
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-semibold tracking-wider text-slate-400 uppercase">
              Mode
            </legend>
            {MODES.map((m) => (
              <label
                key={m.id}
                className={`block cursor-pointer rounded-xl border px-4 py-3 transition ${
                  mode === m.id
                    ? 'border-emerald-500/60 bg-emerald-500/10'
                    : 'border-slate-800 hover:border-slate-700'
                }`}
              >
                <input
                  type="radio"
                  name="mode"
                  value={m.id}
                  checked={mode === m.id}
                  onChange={() => setMode(m.id)}
                  className="sr-only"
                />
                <span className="font-semibold text-white">{m.label}</span>
                <span className="block text-sm text-slate-400">{m.proves}</span>
              </label>
            ))}
          </fieldset>

          <div className="flex items-center justify-between rounded-xl border border-slate-800 px-4 py-3 text-sm">
            <span className="text-slate-400">
              Seat <span className="font-mono text-lg text-white">{label(seatA)}</span>
              {mode === 'different' && (
                <>
                  {' '}
                  and <span className="font-mono text-lg text-white">{label(seatB)}</span>
                </>
              )}
            </span>
            <button type="button" onClick={pickRandom} className="text-emerald-400 hover:underline">
              Random free seat
            </button>
          </div>

          <button
            type="button"
            onClick={race}
            disabled={running || !seatA || seatA.status !== 'AVAILABLE'}
            className="w-full rounded-xl bg-emerald-500 py-4 text-xl font-bold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {running ? 'Racing…' : '🏁 Race!'}
          </button>
          {seatA && seatA.status !== 'AVAILABLE' && !running && (
            <p className="text-sm text-slate-400">
              That seat is taken now: click a free one on the map.
            </p>
          )}
        </div>
      </div>

      <ErrorNotice error={error} />

      <div className="grid gap-4 md:grid-cols-2">
        <PlayerCard label={nameA} email={PLAYER_A} seat={label(seatA)} result={results?.[0]} />
        <PlayerCard
          label={nameB}
          email={mode === 'double' ? PLAYER_A : PLAYER_B}
          seat={label(seatB)}
          result={results?.[1]}
        />
      </div>

      {results && (
        <div className="space-y-5 rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
          <div>
            <h2 className="mb-3 text-sm font-semibold tracking-wider text-slate-400 uppercase">
              When each reply arrived
            </h2>
            <RaceTimeline results={results} />
          </div>
          <div>
            <h2 className="mb-1 text-sm font-semibold tracking-wider text-slate-400 uppercase">
              What happened
            </h2>
            <p className="text-slate-200">{explain(mode, results)}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {releaseIn !== null && (
              <>
                <button
                  type="button"
                  onClick={() => void release()}
                  className="rounded-lg border border-slate-700 px-4 py-2 text-sm font-semibold hover:bg-slate-800"
                >
                  Release seat now
                </button>
                <span className="text-sm text-slate-400">
                  Released automatically in {releaseIn} s.
                </span>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
