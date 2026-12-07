import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type Redis from 'ioredis';

/**
 * A Lua script from src/lib/lua, run with EVALSHA (only the hash goes over the wire) and
 * falling back to EVAL the first time, or after Redis restarted and forgot its script cache.
 */
export function luaScript(name: string) {
  const source = readFileSync(path.join(__dirname, 'lua', `${name}.lua`), 'utf8');
  const sha = createHash('sha1').update(source).digest('hex');

  return async function run(
    client: Redis,
    keys: string[],
    args: (string | number)[],
  ): Promise<unknown> {
    try {
      return await client.evalsha(sha, keys.length, ...keys, ...args);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('NOSCRIPT')) {
        return client.eval(source, keys.length, ...keys, ...args);
      }
      throw err;
    }
  };
}
