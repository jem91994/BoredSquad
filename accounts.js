// Passwords, staying logged in, and proving to a game who someone is.

import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const DAY = 24 * 60 * 60_000;
export const STAY = 30 * DAY; // how long a login, or a pass to a game, lasts

const NAME = /^[a-z0-9_-]{3,16}$/i;
const PASSWORD = { shortest: 8, longest: 200 };

/** What's wrong with these, or null. */
export const nameProblem = (name) => (NAME.test(name) ? null : 'Usernames are 3 to 16 letters, numbers, dashes or underscores.');
export function passwordProblem(password) {
  if (password.length < PASSWORD.shortest) return `Passwords need at least ${PASSWORD.shortest} characters.`;
  if (password.length > PASSWORD.longest) return `Passwords can be up to ${PASSWORD.longest} characters.`;
  return null;
}

// ---------------------------------------------------------------- passwords

const stretch = promisify(scrypt);
const COST = { N: 2 ** 15, r: 8, p: 3 };

// Each one takes 32 MB and a fair bit of work on purpose, so only do two at a time.
let line = [Promise.resolve(), Promise.resolve()];
function inTurn(work) {
  const [first, second] = line;
  const mine = first.then(work);
  line = [second, mine.catch(() => {})];
  return mine;
}

const derive = (password, salt, { N, r, p }) => inTurn(() => stretch(password.normalize('NFKC'), salt, 32, { N, r, p, maxmem: 256 * N * r }));

/** Only this scrambled version is ever stored. The settings go with it, so they can be raised later. */
export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await derive(password, salt, COST);
  return ['scrypt', COST.N, COST.r, COST.p, salt.toString('base64url'), hash.toString('base64url')].join('$');
}

const NOBODY = await hashPassword(randomBytes(16).toString('hex'));

/** Takes as long for a name that doesn't exist, so the wait doesn't reveal who has an account. */
export async function checkPassword(user, password) {
  const [, N, r, p, salt, hash] = (user?.password ?? NOBODY).split('$');
  const theirs = await derive(password, Buffer.from(salt, 'base64url'), { N: Number(N), r: Number(r), p: Number(p) });
  return timingSafeEqual(theirs, Buffer.from(hash, 'base64url')) && Boolean(user);
}

/** Lets each key through `limit` times in `span` ms. */
export class Limiter {
  constructor(limit, span) {
    Object.assign(this, { limit, span, seen: new Map() });
    setInterval(() => {
      for (const [key, { until }] of this.seen) if (until < Date.now()) this.seen.delete(key);
    }, span).unref();
  }

  take(key) {
    let entry = this.seen.get(key);
    if (!entry || entry.until < Date.now()) this.seen.set(key, (entry = { count: 0, until: Date.now() + this.span }));
    return ++entry.count <= this.limit;
  }

  clear(key) {
    this.seen.delete(key);
  }
}

// ---------------------------------------------------------------- staying logged in

export const newToken = () => randomBytes(32).toString('base64url');

/** The store only gets this, so a copy of its data can't be used to log in as anyone. */
export const tokenKey = (token) => createHash('sha256').update(token).digest('base64url');

// ---------------------------------------------------------------- passes
//
// Games run at their own addresses and can't see who's logged in here. So the site
// hands the player's browser a signed note saying who they are, good for one game.
// The game sends it back with the score. It can't be used to log in.

const sign = (secret, kind, body) => createHmac('sha256', secret).update(`${kind}:${body}`).digest('base64url');

function writeNote(secret, kind, note) {
  const body = Buffer.from(JSON.stringify(note)).toString('base64url');
  return `${body}.${sign(secret, kind, body)}`;
}

/** What it says, or null if we didn't write it or it's too old. */
function readNote(secret, kind, text) {
  const [body, signature] = String(text ?? '').split('.');
  if (!signature || !same(signature, sign(secret, kind, body))) return null;
  const note = JSON.parse(Buffer.from(body, 'base64url'));
  return note.until > Date.now() ? note : null;
}

export const writePass = (secret, user, game) => writeNote(secret, 'pass', { id: user.id, name: user.name, game, until: Date.now() + STAY });

/** The id of whoever it belongs to, or null. */
export function readPass(secret, pass, game) {
  const note = readNote(secret, 'pass', pass);
  return note?.game === game ? note.id : null;
}

// Single player games get a note too, saying who started one and when.

export const writeStart = (secret, user, game, extra) => writeNote(secret, 'start', { ...extra, id: user.id, game, at: Date.now(), until: Date.now() + DAY });

/** The note, or null unless this player started this game in the last day. */
export function readStart(secret, text, user, game) {
  const note = readNote(secret, 'start', text);
  return note?.id === user.id && note.game === game ? note : null;
}

/** Compares two secrets without giving away how much of them matched. */
export function same(a, b) {
  const [x, y] = [a, b].map((text) => createHash('sha256').update(String(text)).digest());
  return timingSafeEqual(x, y);
}
