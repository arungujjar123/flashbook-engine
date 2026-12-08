// The fixture written by prepare.ts. Kept apart from lib.js so scripts that don't need it
// (strategies.js) don't fail when it is missing. SharedArray keeps one copy, not one per VU.
import { SharedArray } from 'k6/data';

const data = new SharedArray('fixture', () => [JSON.parse(open('./.fixture.json'))]);

export const fixture = () => data[0];

/** Each VU acts as its own user, so per-user rules (ownership, idempotency) are exercised. */
export const tokenForVu = (f) => f.tokens[(__VU - 1) % f.tokens.length];
