# FlashBook demo UI

A small React app whose only job is to show what the backend does. The plan is in
[docs/WEB_UI_PLAN.md](../docs/WEB_UI_PLAN.md).

```bash
npm run dev            # in the repo root: the API on :3000
npm run web:dev        # the UI on http://localhost:5173, proxying API paths to :3000
```

In production Express serves the built app (`web/dist`) from the same origin as the API, so
there is no CORS anywhere. `npm run web:build` builds it; the Dockerfile does the same in its own
stage. Only the routes listed in `UI_ROUTES` (`src/web/web.router.ts`) fall back to
`index.html`, so unknown API paths still get the API's JSON 404.

The UI logs in as seeded demo users (`user1`..`user50`) and caches each token in localStorage,
because logins are rate limited per IP. It books into the show that starts last, which the seed
puts a year ahead so it never stops taking holds.

| Path            | Page                                                          |
| --------------- | ------------------------------------------------------------- |
| `/`             | What the engine is                                            |
| `/book/:showId` | Live seat map (polled every 1.5 s; unchanged maps are `304`)  |
| `/race`         | Two users race for one seat (or two seats, or a double click) |
| `/how-it-works` | The three safety layers and the load-test results             |
| `/me`           | My bookings                                                   |
