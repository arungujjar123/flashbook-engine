import { Link } from 'react-router';

const REPO_URL = 'https://github.com/arungujjar123/flashbook-engine';

const LAYERS = [
  {
    n: 1,
    title: 'Redis Lua script',
    text: 'Locks every requested seat at once or none, atomically, with the hold’s TTL. Most losers are turned away here in about a millisecond and never reach Postgres.',
  },
  {
    n: 2,
    title: 'Postgres conditional UPDATE',
    text: 'Flips seats AVAILABLE → HELD only if they are still AVAILABLE, rows locked in a fixed order. This is the real guarantee: it holds even if Redis lost a lock.',
  },
  {
    n: 3,
    title: 'Unique constraint',
    text: 'A show seat can belong to one booking only. The database itself refuses a second one, whatever the code above it does.',
  },
];

const FLOW = [
  ['Seat map', 'GET /shows/:id/seats, served from Redis with an ETag'],
  ['Hold', 'POST /shows/:id/holds: seats are yours for 5 minutes'],
  ['Checkout', 'POST /bookings: PENDING_PAYMENT, a payment starts'],
  ['Webhook', 'POST /webhooks/payment, HMAC-signed: CONFIRMED'],
  ['Expiry', 'BullMQ delayed job + sweep: unpaid seats return'],
];

const STRATEGIES = [
  ['naive (read, then write)', '103', '15.3 s', '110', '10'],
  ['pessimistic (SELECT … FOR UPDATE)', '171', '9.9 s', '100', '0'],
  ['optimistic (version + retry)', '201', '8.7 s', '100', '0'],
  ['redis-lua (what the API uses)', '234', '4.4 s', '100', '0'],
];

export function HowItWorksPage() {
  return (
    <div className="max-w-4xl space-y-12">
      <section className="space-y-3">
        <h1 className="text-3xl font-bold text-white">How it works</h1>
        <p className="text-slate-300">
          A flash sale is thousands of people asking for the same few seats in the same second. The
          engine has to say yes to exactly one of them per seat, quickly, and never leave a seat
          stuck on hold.
        </p>
      </section>

      <section className="space-y-4">
        <h2 className="text-xl font-semibold text-white">A booking, step by step</h2>
        <ol className="grid gap-3 sm:grid-cols-5">
          {FLOW.map(([title, text], i) => (
            <li key={title} className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
              <p className="text-xs text-emerald-400">Step {i + 1}</p>
              <p className="font-semibold text-white">{title}</p>
              <p className="mt-1 text-xs text-slate-400">{text}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="space-y-4">
        <h2 className="text-xl font-semibold text-white">Three layers against double booking</h2>
        <div className="space-y-3">
          {LAYERS.map((layer) => (
            <div
              key={layer.n}
              className="flex gap-4 rounded-xl border border-slate-800 bg-slate-900/50 p-5"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 font-bold text-emerald-300">
                {layer.n}
              </span>
              <div>
                <p className="font-semibold text-white">{layer.title}</p>
                <p className="text-sm text-slate-300">{layer.text}</p>
              </div>
            </div>
          ))}
        </div>
        <p className="text-sm text-slate-400">
          The{' '}
          <Link to="/race" className="text-emerald-400 hover:underline">
            race demo
          </Link>{' '}
          shows which layer stopped the loser (the <span className="font-mono">X-Rejected-By</span>{' '}
          header).
        </p>
      </section>

      <section className="space-y-4">
        <h2 className="text-xl font-semibold text-white">Measured: 2,000 users, 100 seats</h2>
        <p className="text-sm text-slate-400">
          k6, one attempt per virtual user, against tables with no unique constraint so a wrong
          strategy really can oversell. One laptop ran everything, so these are floors, not
          ceilings.
        </p>
        <div className="overflow-x-auto rounded-xl border border-slate-800">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-900 text-slate-400">
              <tr>
                {['Strategy', 'req/s', 'p95', 'Bookings', 'Oversold'].map((h) => (
                  <th key={h} className="px-4 py-2 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {STRATEGIES.map(([name, rps, p95, bookings, oversold]) => (
                <tr key={name} className="border-t border-slate-800">
                  <td className="px-4 py-2 text-slate-200">{name}</td>
                  <td className="px-4 py-2 font-mono">{rps}</td>
                  <td className="px-4 py-2 font-mono">{p95}</td>
                  <td className="px-4 py-2 font-mono">{bookings}</td>
                  <td
                    className={`px-4 py-2 font-mono ${oversold === '0' ? 'text-emerald-400' : 'font-bold text-rose-400'}`}
                  >
                    {oversold}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="flex flex-wrap gap-3">
        <a
          href="/docs"
          className="rounded-lg border border-slate-700 px-5 py-2.5 font-semibold hover:bg-slate-900"
        >
          API docs (Swagger)
        </a>
        <a
          href={REPO_URL}
          className="rounded-lg border border-slate-700 px-5 py-2.5 font-semibold hover:bg-slate-900"
        >
          Source on GitHub
        </a>
      </section>
    </div>
  );
}
