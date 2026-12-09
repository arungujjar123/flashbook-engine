# FlashBook Engine: Demo Web UI Plan

A small UI whose only job is to **show what the backend does**: seats changing colour live, and two users
racing for one seat with exactly one winner. It is not a product frontend. Target: 3–4 days.

---

## 1. Decisions

| Decision | Choice | Why |
|---|---|---|
| Stack | React 19 + Vite + TypeScript + Tailwind | Fast to build, typed, small bundle |
| Data fetching | TanStack Query | Polling, caching, loading/error states for free |
| Routing | React Router | 5 pages |
| Where it lives | `web/` in this repo, its own `package.json` | Backend dependencies stay clean |
| How it is served | Built to `web/dist`, served by Express from the same origin | One deploy, one URL, **no CORS** |
| Dev setup | Vite dev server with a proxy to `localhost:3000` | No CORS in development either |
| Login | "Continue as demo user" (seeded `user1`..`user50`) | A recruiter should not have to sign up |

---

## 2. Folder structure

```
web/
├─ index.html
├─ package.json              # react, react-dom, react-router, @tanstack/react-query, tailwindcss
├─ vite.config.ts            # dev proxy: /auth /shows /holds /bookings /events /health -> :3000
├─ tsconfig.json
└─ src/
   ├─ main.tsx               # QueryClientProvider + Router
   ├─ App.tsx                # routes + Layout
   ├─ api/
   │  ├─ client.ts           # fetch wrapper: base URL, Bearer token, Idempotency-Key, ApiError
   │  ├─ endpoints.ts        # login, getEvents, getShows, getSeatMap, createHold, releaseHold, ...
   │  └─ types.ts            # SeatMap, Hold, Booking, ApiErrorBody (mirror the OpenAPI spec)
   ├─ auth/
   │  └─ demoUsers.ts        # log in userN once, cache { email, token } in localStorage, re-login on 401
   ├─ hooks/
   │  ├─ useSeatMap.ts       # polls GET /shows/:id/seats every 1.5 s (ETag makes repeats 304s)
   │  ├─ useBooking.ts       # polls GET /bookings/:id until CONFIRMED / FAILED / EXPIRED
   │  ├─ useCountdown.ts     # mm:ss until hold.expiresAt
   │  └─ useServerWake.ts    # GET /health on load; shows "waking up" while the free-tier server starts
   ├─ components/
   │  ├─ Layout.tsx          # header nav, WakeBanner, footer links (GitHub, /docs)
   │  ├─ SeatGrid.tsx        # rows A–T x 25; colour by status; selectable; tier shading
   │  ├─ Legend.tsx          # available / held / booked / selected
   │  ├─ Countdown.tsx
   │  ├─ StatusBadge.tsx     # PENDING_PAYMENT, CONFIRMED, EXPIRED, FAILED
   │  └─ ErrorNotice.tsx     # shows error.code + message + requestId
   ├─ race/
   │  ├─ runRace.ts          # fires both requests together, measures each one
   │  ├─ PlayerCard.tsx      # one racer: user, status, latency, response
   │  └─ RaceTimeline.tsx    # two bars showing when each request finished
   └─ pages/
      ├─ HomePage.tsx        # one-paragraph pitch + 3 buttons: Book, Race demo, How it works
      ├─ BookPage.tsx        # /book/:showId  seat map -> hold -> pay -> confirmed
      ├─ RacePage.tsx        # /race
      ├─ HowItWorksPage.tsx  # /how-it-works  diagram, 3 safety layers, load-test table
      └─ MyBookingsPage.tsx  # /me
```

UI routes are `/`, `/book/:showId`, `/race`, `/how-it-works`, `/me`. They are chosen so they never clash
with API paths (`/shows/...`, `/holds/...`, `/bookings/...`, `/docs`).

### API client rules (`api/client.ts`)

- Every `POST /shows/:id/holds` and `POST /bookings` sends `Idempotency-Key: crypto.randomUUID()`.
  A retry of the *same* user action reuses the same key; a new action gets a new key.
- Every error is turned into `ApiError { status, code, message, requestId }` from the server's
  `{ error: { code, message, requestId } }` body, so the UI can show `SEAT_UNAVAILABLE` etc. as-is.
- Keep `X-Request-Id` and `Idempotent-Replayed` response headers; the race page displays them.

---

## 3. Pages

### Book (`/book/:showId`)

1. Seat grid, refreshed every 1.5 s, so other people's holds and bookings appear live.
2. Click seats → **Hold** → hold card with seats, total (₹ from paise) and a 5-minute countdown.
3. **Pay** → `POST /bookings`; the mock gateway calls the webhook on its own; `useBooking` polls
   until the booking is `CONFIRMED` (or `FAILED` / `EXPIRED`) and shows the result.
4. **Release** → `DELETE /holds/:id`.
5. Errors shown with their code: `SEAT_UNAVAILABLE`, `HOLD_EXPIRED`, `RATE_LIMITED` (with retry time).

### How it works (`/how-it-works`)

Static page: architecture diagram, the 3 safety layers
(Redis Lua hold → Postgres conditional update → unique constraint), the load-test table from the README,
and links to `/docs` and GitHub.

### My bookings (`/me`)

List of the demo user's bookings with status. Needs a new `GET /bookings` endpoint (section 5).

---

## 4. Race demo (`/race`) — the main page

Goal: in 10 seconds, anyone sees that two people clicking the same seat at the same moment
produces **exactly one winner**.

### Layout

```
┌──────────────────────── Race demo ────────────────────────┐
│ Seat: [ A12 ▼ ]  (or "pick a random free seat")            │
│ Mode: (•) Same seat   ( ) Different seats   ( ) Double click│
│                     [  🏁  RACE!  ]                         │
├───────────── Player A ─────────────┬──────── Player B ──────┤
│ user1@flashbook.dev                │ user2@flashbook.dev    │
│ ✅ 201 Seat held                   │ ❌ 409 SEAT_UNAVAILABLE│
│ 38 ms · hold 7f3c… · 04:59 left    │ 41 ms · req-id 9b2e…   │
├────────────────────────────────────┴────────────────────────┤
│ Timeline  A ███████ 38 ms                                    │
│           B ████████ 41 ms                                   │
├─────────────────────────────────────────────────────────────┤
│ What happened: both requests reached the server together.   │
│ Redis let only one of them place the hold; the other was    │
│ rejected before touching Postgres. [Release seat] [Again]   │
└─────────────────────────────────────────────────────────────┘
```

### Modes (each one proves one backend feature)

| Mode | What it sends | Expected result | Proves |
|---|---|---|---|
| **Same seat** | user1 and user2 hold the same seat at once | one 201, one 409 | no double booking |
| **Different seats** | user1 → A12, user2 → A13 at once | both 201 | locking is per seat, not one global lock |
| **Double click** | user1 sends the same request twice with the **same** Idempotency-Key | one hold; second reply is `409 REQUEST_IN_PROGRESS` or a replay (`Idempotent-Replayed: true`) | idempotency |

### `runRace.ts`

```ts
type RaceResult = {
  player: 'A' | 'B';
  status: number;          // 201 / 409 / ...
  code?: string;           // SEAT_UNAVAILABLE, REQUEST_IN_PROGRESS, ...
  holdId?: string;
  latencyMs: number;
  requestId: string | null;
  replayed: boolean;       // Idempotent-Replayed header
};

export async function runRace(plan: { token: string; seatId: string; key: string }[], showId: string) {
  const t0 = performance.now();
  // Build both requests first, then start them in the same tick.
  const runs = plan.map((p, i) => async (): Promise<RaceResult> => {
    const start = performance.now();
    const res = await fetch(`/shows/${showId}/holds`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${p.token}`,
        'idempotency-key': p.key,
      },
      body: JSON.stringify({ seatIds: [p.seatId] }),
    });
    const body = await res.json().catch(() => ({}));
    return {
      player: i === 0 ? 'A' : 'B',
      status: res.status,
      code: body?.error?.code,
      holdId: body?.id,
      latencyMs: Math.round(performance.now() - start),
      requestId: res.headers.get('x-request-id'),
      replayed: res.headers.get('idempotent-replayed') === 'true',
    };
  });
  const results = await Promise.all(runs.map((run) => run()));
  return { results, totalMs: Math.round(performance.now() - t0) };
}
```

### Keeping the demo show clean

- The race only **holds** seats, it never pays, so it does not use up the show.
- After a race the winner's hold is released automatically after 30 s (`DELETE /holds/:id`),
  or at once with **Release seat**. Expired holds are also freed by the worker.
- "Pick a random free seat" chooses from the current seat map so the race does not start on a taken seat.

### Limits to respect (current server config)

- Login: `RATE_LIMIT_AUTH_MAX` = 10 per minute per IP. Log each demo user in once and cache the token;
  never log in on every race.
- Holds/bookings: 30 per minute per user, 300 per minute per IP. A visitor pressing Race repeatedly
  will eventually see `429 RATE_LIMITED`; show its `Retry-After` as a friendly countdown.
- Optional "crowd mode" (more than 2 racers) is limited to ~8 users by the login limit.

---

## 5. Backend changes needed

1. **Serve the UI** (production): after the API routers and before `notFound`,
   `express.static('web/dist')`, plus an `index.html` fallback **only** for the UI routes in section 2.
2. **Dockerfile**: add a stage that runs `npm ci && npm run build` in `web/` and copies `web/dist` into the image.
3. **`GET /bookings`**: list the current user's bookings (for `/me`).
4. **A demo show that does not go stale**: the seed creates shows that start "tomorrow", so after that
   date every hold fails with `SHOW_STARTED`. Add a demo show that starts far in the future
   (e.g. +1 year), and an `npm run demo:reset` script that frees its seats, to run on the deployed DB.
5. **Optional, great for the demo:** a response header `X-Rejected-By: redis | postgres` on 409s,
   so the race page can say exactly which layer stopped the loser.
6. **CI**: add `npm ci && npm run build` for `web/` (and its typecheck) to the workflow.

---

## 6. Order of work

| Day | Work | Done when |
|---|---|---|
| 1 | Vite + Tailwind scaffold, dev proxy, `api/client.ts`, demo login, `SeatGrid` with polling | Seat map of the demo show renders and updates |
| 2 | Book page: hold, countdown, pay, poll booking, release, error notices | A full booking reaches CONFIRMED from the UI |
| 3 | Race page: 3 modes, `runRace`, player cards, timeline, auto-release | Same-seat race always shows one ✅ and one ❌ |
| 4 | How it works, My bookings, backend changes (section 5), deploy, 30 s demo GIF in README | Live URL shows the UI; README has the GIF |

**Demo GIF tip:** record the race page with the seat map open in a second window (seat turns yellow
the moment the winner is decided). Put it at the very top of the README.
