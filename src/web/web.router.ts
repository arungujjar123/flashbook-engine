import { existsSync } from 'node:fs';
import path from 'node:path';
import express, { Router } from 'express';

/**
 * Paths the React app routes itself (web/src/App.tsx). Only these fall back to index.html,
 * so an unknown API path still gets the API's JSON 404 rather than the app's HTML.
 */
export const UI_ROUTES = ['/', '/book', '/book/:showId', '/race', '/how-it-works', '/me'];

export const DEFAULT_WEB_DIST = path.resolve(process.cwd(), 'web', 'dist');

/** Serves the built demo UI from the same origin as the API, or null if it was not built. */
export function webRouter(distDir: string = DEFAULT_WEB_DIST): Router | null {
  const indexFile = path.join(distDir, 'index.html');
  if (!existsSync(indexFile)) return null;

  const router = Router();
  // Vite puts a content hash in every asset name, so they can be cached for good.
  router.use(
    '/assets',
    express.static(path.join(distDir, 'assets'), { immutable: true, maxAge: '1y', index: false }),
  );
  router.get(UI_ROUTES, (_req, res) => {
    // Always revalidated, so a new deploy's asset names are picked up at once.
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexFile);
  });
  return router;
}
