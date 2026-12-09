import { NavLink, Outlet } from 'react-router';
import { useServerWake } from '../hooks/useServerWake';

const REPO_URL = 'https://github.com/arungujjar123/flashbook-engine';

const navClass = ({ isActive }: { isActive: boolean }) =>
  `rounded-md px-3 py-1.5 text-sm transition ${isActive ? 'bg-slate-800 text-white' : 'text-slate-300 hover:text-white'}`;

export function Layout() {
  const wake = useServerWake();

  return (
    <div className="flex min-h-screen flex-col">
      <header className="border-b border-slate-800">
        <nav className="mx-auto flex max-w-6xl items-center gap-2 px-4 py-3">
          <NavLink to="/" className="mr-4 font-semibold tracking-tight text-white">
            🎟️ FlashBook <span className="text-slate-400">Engine</span>
          </NavLink>
          <NavLink to="/" end className={navClass}>
            Home
          </NavLink>
          <NavLink to="/book" className={navClass}>
            Book
          </NavLink>
          <NavLink to="/race" className={navClass}>
            Race demo
          </NavLink>
          <NavLink to="/how-it-works" className={navClass}>
            How it works
          </NavLink>
          <NavLink to="/me" className={navClass}>
            My bookings
          </NavLink>
          <a href="/docs" className="ml-auto text-sm text-slate-300 hover:text-white">
            API docs ↗
          </a>
          <a href={REPO_URL} className="text-sm text-slate-300 hover:text-white">
            GitHub ↗
          </a>
        </nav>
      </header>

      {wake === 'waking' && (
        <div role="status" className="bg-amber-500/15 px-4 py-2 text-center text-sm text-amber-200">
          Waking up the server… it sleeps on the free plan and takes up to a minute to start.
        </div>
      )}

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">
        <Outlet />
      </main>

      <footer className="border-t border-slate-800 px-4 py-4 text-center text-xs text-slate-500">
        A demo of the FlashBook Engine backend: Node, Express, Postgres, Redis and BullMQ.
      </footer>
    </div>
  );
}
