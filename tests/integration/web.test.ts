import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '@/app';

// A stand-in for web/dist, so the test does not depend on the UI having been built.
const dist = mkdtempSync(path.join(tmpdir(), 'flashbook-web-'));
mkdirSync(path.join(dist, 'assets'));
writeFileSync(path.join(dist, 'index.html'), '<!doctype html><div id="root"></div>');
writeFileSync(path.join(dist, 'assets', 'index-abc123.js'), 'console.log(1)');
afterAll(() => rmSync(dist, { recursive: true, force: true }));

const app = createApp({ webDistDir: dist });

describe('demo UI', () => {
  it.each(['/', '/book', '/book/some-show-id', '/race', '/how-it-works', '/me'])(
    'serves index.html for the UI route %s',
    async (url) => {
      const res = await request(app).get(url);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/html/);
      expect(res.headers['cache-control']).toBe('no-cache');
      expect(res.text).toContain('<div id="root">');
    },
  );

  it('serves hashed assets with a long cache life', async () => {
    const res = await request(app).get('/assets/index-abc123.js');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toContain('immutable');
  });

  it('answers a missing asset with 404, not the app', async () => {
    const res = await request(app).get('/assets/nope.js');
    expect(res.status).toBe(404);
  });

  it('leaves API routes and API 404s alone', async () => {
    expect((await request(app).get('/openapi.json')).headers['content-type']).toMatch(/json/);
    const missing = await request(app).get('/no-such-path');
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('NOT_FOUND');
  });

  it('is skipped when the UI was not built', async () => {
    const res = await request(createApp({ webDistDir: path.join(dist, 'missing') })).get('/');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});
