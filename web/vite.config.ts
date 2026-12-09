import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development the API runs on :3000; proxying its paths keeps the browser on one origin,
// exactly as in production where Express serves this build.
const API_PATHS = [
  '/auth',
  '/events',
  '/shows',
  '/holds',
  '/bookings',
  '/health',
  '/docs',
  '/openapi.json',
];
const target = process.env.API_URL ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: Object.fromEntries(API_PATHS.map((path) => [path, { target, changeOrigin: true }])),
  },
});
