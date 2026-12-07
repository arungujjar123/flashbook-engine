// tsc only emits .js; copy the non-TypeScript files the app reads at runtime into dist/.
import { cpSync } from 'node:fs';

cpSync('src/lib/lua', 'dist/lib/lua', { recursive: true });
