import { login } from '../api/endpoints';

/** Seeded accounts (prisma/seed.ts): user1..user50, all with this password. */
export const DEMO_USER_COUNT = 50;
const DEMO_PASSWORD = 'Password123!';
const STORAGE_KEY = 'flashbook.demoSessions';

export interface DemoSession {
  email: string;
  token: string;
  /** JWT expiry, ms since epoch. */
  expiresAt: number;
}

export const demoEmail = (n: number) => `user${n}@flashbook.dev`;

function readAll(): Record<string, DemoSession> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, DemoSession>;
  } catch {
    return {};
  }
}

function tokenExpiry(token: string): number {
  try {
    const payload = JSON.parse(
      atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')),
    ) as {
      exp?: number;
    };
    return (payload.exp ?? 0) * 1000;
  } catch {
    return 0;
  }
}

const inflight = new Map<string, Promise<DemoSession>>();

/**
 * A token for a demo user. Logins are rate limited per IP (10 a minute), so each user logs in
 * once and the token is reused from localStorage until it is about to expire.
 */
export async function getDemoSession(
  email: string,
  { forceRefresh = false } = {},
): Promise<DemoSession> {
  const cached = readAll()[email];
  if (!forceRefresh && cached && cached.expiresAt - Date.now() > 30_000) return cached;

  let pending = inflight.get(email);
  if (!pending) {
    pending = login(email, DEMO_PASSWORD)
      .then(({ token }) => {
        const session = { email, token, expiresAt: tokenExpiry(token) };
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readAll(), [email]: session }));
        return session;
      })
      .finally(() => inflight.delete(email));
    inflight.set(email, pending);
  }
  return pending;
}

const CURRENT_KEY = 'flashbook.currentUser';

/**
 * The demo user this browser books as. Picked at random once, so two visitors are unlikely to
 * share an account; user1 and user2 are left for the race demo.
 */
export function currentDemoEmail(): string {
  let email = localStorage.getItem(CURRENT_KEY);
  if (!email) {
    email = demoEmail(3 + Math.floor(Math.random() * (DEMO_USER_COUNT - 2)));
    localStorage.setItem(CURRENT_KEY, email);
  }
  return email;
}
