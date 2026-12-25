// Serves the BoredSquad site: the pages, accounts and leaderboards, and sending players
// on to the games.
//
// Each game is its own app with its own server. /play/<id> looks the game up in games.js
// and redirects to wherever it's running. When a game ends, its server posts the scores
// to /api/results here. Single player games are only web pages, so the site serves those
// itself at /games/<id>/, and they use /api/solo/<id>.

import { createServer } from 'node:http';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STAY, Limiter, checkPassword, hashPassword, nameProblem, newToken, passwordProblem, readPass, readStart, same, tokenKey, writePass, writeStart } from './accounts.js';
import { games } from './games.js';
import * as pages from './pages.js';
import { kinds } from './scores.js';
import { rules } from './solo.js';
import { FileStore } from './store.js';

const PUBLIC = fileURLToPath(new URL('./public', import.meta.url));
const DATA = process.env.DATA_DIR || fileURLToPath(new URL('./data', import.meta.url));
const GAMES = process.env.GAMES_DIR || fileURLToPath(new URL('..', import.meta.url)); // where the games' folders are
const PORT = Number(process.env.PORT) || 8080;
const COOKIE = 'boredsquad';

const store = await FileStore.open(join(DATA, 'boredsquad.json'));
const gameKey = await findGameKey();

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};

const SAFETY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'self'; base-uri 'none'",
};

// ---------------------------------------------------------------- requests

/** Something the visitor should be told, with the right status code. */
class Problem extends Error {
  constructor(status, title, text) {
    super(text);
    Object.assign(this, { status, title });
  }
}
const nothingHere = () => new Problem(404, 'Nothing here', 'That page doesn’t exist.');

const server = createServer(async (request, response) => {
  let user = null;
  try {
    const url = new URL(request.url, 'http://localhost');
    const parts = url.pathname.split('/').slice(1).map(decodeURIComponent);
    if (url.pathname === '/healthz') return reply(response, 200, 'ok');
    if (url.pathname === '/api/results' && request.method === 'POST') return await takeResults(request, response);

    const reading = request.method === 'GET' || request.method === 'HEAD';
    if (!reading && request.method !== 'POST') return reply(response, 405, 'Not allowed');
    if (reading && parts[0] === 'games') return await gameFile(response, url, parts);
    if (reading && extname(url.pathname)) return await file(response, parts.join('/'));

    user = await whoIs(request);
    if (parts[0] === 'api' && parts[1] === 'solo') return await solo({ request, response, user, parts });
    const visit = { request, response, user, url, parts };
    if (reading) return await (Object.hasOwn(PAGES, parts[0]) ? PAGES[parts[0]] : missing)(visit);

    // Another website could make someone's browser send a form here. This is how we'd tell.
    if (!fromThisSite(request)) throw new Problem(403, 'That didn’t come from BoredSquad', 'Go back, reload the page and try again.');
    const action = Object.hasOwn(FORMS, url.pathname) ? FORMS[url.pathname] : missing;
    return await action({ ...visit, form: new URLSearchParams(await readBody(request, 8 * 1024)) });
  } catch (error) {
    const known = error instanceof Problem ? error
      : ['ENOENT', 'EISDIR', 'ERR_INVALID_ARG_VALUE'].includes(error.code) || error instanceof URIError ? nothingHere()
        : null;
    if (!known) console.error(error);
    if (response.headersSent) return response.end();
    const { status, title, message } = known ?? new Problem(500, 'Something went wrong', 'Try that again in a moment.');
    return page(response, pages.message(user, title, message), status);
  }
});

const missing = () => { throw nothingHere(); };

function reply(response, status, body, headers = {}) {
  response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-cache', ...SAFETY, ...headers });
  response.end(body);
}

const page = async (response, html, status = 200) => reply(response, status, await html, { 'Content-Type': TYPES['.html'] });

/** 303, so that reloading the next page doesn't send the form again. */
const goTo = (response, address, headers = {}) => reply(response, 303, '', { Location: address, ...headers });

async function file(response, name, folder = PUBLIC) {
  const path = normalize(join(folder, name));
  if (!path.startsWith(folder + sep)) throw nothingHere();
  return reply(response, 200, await readFile(path), { 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream' });
}

async function readBody(request, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Problem(413, 'That’s too much', 'Try again with something shorter.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function fromThisSite({ headers }) {
  try {
    return new URL(headers.origin).host === headers.host;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- pages

const PAGES = {
  '': ({ response, user }) => page(response, pages.home(user, games)),

  login: ({ response, user, url }) => (user ? goTo(response, safeNext(url.searchParams) || '/') : page(response, pages.login(user, { next: safeNext(url.searchParams) }))),
  signup: ({ response, user, url }) => (user ? goTo(response, safeNext(url.searchParams) || '/') : page(response, pages.signup(user, { next: safeNext(url.searchParams) }))),
  settings: ({ response, user, url }) => (user ? page(response, pages.settings(user, { done: url.searchParams.has('done') })) : goTo(response, '/login?next=/settings')),

  async leaderboard({ response, user, parts: [, id] }) {
    const game = id ? games.find((g) => g.id === id) : games.find((g) => g.scores) ?? games[0];
    if (!game) throw nothingHere();
    return page(response, pages.leaderboard(user, games, game, await store.leaderboard(game.id, kinds[game.scores])));
  },

  async players({ response, user, parts: [, name] }) {
    const person = await store.userByName(name ?? '');
    if (!person) throw new Problem(404, 'No such player', 'Nobody here goes by that name.');
    const stats = [];
    for (const game of games) {
      const row = (await store.leaderboard(game.id, kinds[game.scores])).find((r) => r.userId === person.id);
      if (row) stats.push({ game, row });
    }
    return page(response, pages.player(user, person, games, stats, await store.recentResults(person.id, 10)));
  },

  play,
};

/** Where to go after logging in. Only ever somewhere on this site. */
function safeNext(values) {
  const next = values.get('next') ?? '';
  try {
    const url = new URL(next, 'http://here');
    return next.startsWith('/') && url.origin === 'http://here' ? url.pathname + url.search : '';
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------- accounts

const wrongPasswords = new Limiter(10, 15 * 60_000); // for each username
const newAccounts = new Limiter(20, 60 * 60_000); //    for each address
const TOO_MANY = 'Too many wrong passwords. Wait 15 minutes and try again.';

const FORMS = {
  async '/signup'({ request, response, user, form }) {
    const name = (form.get('name') ?? '').trim();
    const password = form.get('password') ?? '';
    const next = safeNext(form);
    const refuse = (problem, status = 400) => page(response, pages.signup(user, { name, next, problem }), status);

    const problem = nameProblem(name) ?? passwordProblem(password);
    if (problem) return refuse(problem);
    if (await store.userByName(name)) return refuse('Someone already has that username.', 409);
    if (!newAccounts.take(request.socket.remoteAddress)) return refuse('That’s a lot of new accounts. Try again in an hour.', 429);
    const created = await store.createUser(name, await hashPassword(password));
    if (!created) return refuse('Someone already has that username.', 409);
    return goTo(response, next || `/players/${created.name}`, await logIn(request, created));
  },

  async '/login'({ request, response, user, form }) {
    const name = (form.get('name') ?? '').trim();
    const next = safeNext(form);
    const refuse = (problem, status) => page(response, pages.login(user, { name, next, problem }), status);

    const found = await rightPassword(name, form.get('password'));
    if (found === 'wait') return refuse(TOO_MANY, 429);
    if (!found) return refuse('That username and password don’t match.', 401);
    return goTo(response, next || '/', await logIn(request, found));
  },

  async '/logout'({ request, response }) {
    const token = tokenFrom(request);
    if (token) await store.deleteSession(tokenKey(token));
    return goTo(response, '/', { 'Set-Cookie': cookie(request, '', 0) });
  },

  async '/settings/password'({ request, response, user, form }) {
    if (!user) return goTo(response, '/login?next=/settings');
    const password = form.get('password') ?? '';
    const refuse = (problem, status = 400) => page(response, pages.settings(user, { problem }), status);

    const right = await rightPassword(user.name, form.get('current'));
    if (right === 'wait') return refuse(TOO_MANY, 429);
    if (!right) return refuse('Your current password isn’t right.', 401);
    const problem = passwordProblem(password);
    if (problem) return refuse(problem);
    await store.setPassword(user.id, await hashPassword(password));
    await store.deleteSessionsOf(user.id);
    return goTo(response, '/settings?done', await logIn(request, user));
  },

  async '/settings/delete'({ request, response, user, form }) {
    if (!user) return goTo(response, '/login?next=/settings');
    const right = await rightPassword(user.name, form.get('current'));
    if (right === 'wait') return page(response, pages.settings(user, { wrong: TOO_MANY }), 429);
    if (!right) return page(response, pages.settings(user, { wrong: 'That password isn’t right.' }), 401);
    await store.deleteUser(user.id);
    return goTo(response, '/', { 'Set-Cookie': cookie(request, '', 0) });
  },
};

/** The user if it's right, null if it's wrong, or 'wait' after too many wrong ones. */
async function rightPassword(name, password) {
  const key = name.toLowerCase().slice(0, 20);
  if (!wrongPasswords.take(key)) return 'wait';
  const user = await store.userByName(name);
  if (!(await checkPassword(user, (password ?? '').slice(0, 1000)))) return null;
  wrongPasswords.clear(key);
  return user;
}

/** Starts a session and returns the header that remembers it. */
async function logIn(request, user) {
  const token = newToken();
  await store.addSession(tokenKey(token), user.id, Date.now() + STAY);
  return { 'Set-Cookie': cookie(request, token, STAY / 1000) };
}

function cookie(request, value, seconds) {
  const secure = request.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure}`;
}

function tokenFrom(request) {
  const pairs = (request.headers.cookie ?? '').split(';').map((pair) => pair.trim().split('='));
  return pairs.find(([name]) => name === COOKIE)?.[1] || null;
}

async function whoIs(request) {
  const token = tokenFrom(request);
  return token ? store.userBySession(tokenKey(token)) : null;
}

// ---------------------------------------------------------------- sending people to a game

/**
 * /play/<id>              guests go straight through
 * /play/<id>?room=ABCD    to a game that's already open
 * /play/<id>?login        asks them to log in first; the games link here
 */
async function play({ request, response, user, url, parts: [, id] }) {
  const game = games.find((g) => g.id === id);
  if (!game) throw new Problem(404, 'No such game', 'We don’t have a game at that address.');
  if (url.searchParams.has('login') && !user) return goTo(response, `/login?next=${encodeURIComponent(url.pathname + url.search)}`);

  if (game.folder) {
    const there = await stat(join(GAMES, game.folder, 'index.html')).catch(() => null);
    if (!there) throw new Problem(503, `${game.name} isn’t here`, `Its folder, ${game.folder}, belongs next to BoredSquad’s. Put it there, then reload this page.`);
    return goTo(response, `/games/${game.id}/`);
  }

  const address = new URL(game.address);
  if (address.hostname === 'localhost') {
    if (!(await isRunning(address))) {
      throw new Problem(503, `${game.name} isn’t running`, `Start it in its own folder with “npm start”, then reload this page. BoredSquad is looking for it at ${address.origin}.`);
    }
    // "localhost" means nothing to a phone, so keep whatever address it used to get here.
    address.hostname = new URL(`http://${request.headers.host}`).hostname;
  }
  const room = url.searchParams.get('room') ?? '';
  if (/^[a-z]{4}$/i.test(room)) address.pathname = `/${room.toUpperCase()}`;
  // After the # it stays in the player's browser, and out of server logs.
  if (game.scores) address.hash = user ? `pass=${writePass(await store.secret(), user, game.id)}` : 'guest';
  return reply(response, 302, '', { Location: address.href, 'Cache-Control': 'no-store' });
}

/** /games/<id>/…, for the games that are only web pages. Nothing else in their folders is served. */
async function gameFile(response, url, [, id, ...rest]) {
  const game = games.find((g) => g.id === id && g.folder);
  if (!game || rest.some((part) => part.startsWith('.'))) throw nothingHere();
  if (!rest.length) return goTo(response, `${url.pathname}/`); // so that its own links work
  const name = rest.join('/') || 'index.html';
  if (!TYPES[extname(name)]) throw nothingHere();
  return file(response, name, join(GAMES, game.folder));
}

async function isRunning(address) {
  try {
    await fetch(address, { method: 'HEAD', signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- scores coming back from a game

const answerer = (response) => (status, body) => reply(response, status, JSON.stringify(body), { 'Content-Type': 'application/json' });

/**
 * For the single player games, which run in the player's own browser:
 *   GET  /api/solo/<id>          { name, best }, or { name: null } for a guest
 *   POST /api/solo/<id>/start    { run, … } with the note to send back at the end
 *   POST /api/solo/<id>/finish   { run, score, … } in, { best, record } out
 * What a possible score looks like is in solo.js.
 */
async function solo({ request, response, user, parts: [, , id, action] }) {
  const answer = answerer(response);
  const game = games.find((g) => g.id === id && g.folder && g.scores);
  if (!game || !Object.hasOwn(rules, id)) return answer(404, { error: 'No such game' });
  const kind = kinds[game.scores];

  if (request.method !== 'POST') {
    if (action) return answer(404, { error: 'Nothing here' });
    const row = user && (await store.leaderboard(id, kind)).find((r) => r.userId === user.id);
    return answer(200, { name: user?.name ?? null, best: row?.best ?? null });
  }
  if (!fromThisSite(request)) return answer(403, { error: 'That didn’t come from BoredSquad.' });
  if (!user) return answer(401, { error: 'You’ve been logged out, so that one wasn’t saved.' });

  const secret = await store.secret();
  if (action === 'start') {
    const extra = rules[id].start?.() ?? {};
    return answer(200, { ...extra, run: writeStart(secret, user, id, extra) });
  }
  if (action !== 'finish') return answer(404, { error: 'Nothing here' });

  let sent;
  try {
    sent = JSON.parse(await readBody(request, 64 * 1024)) ?? {};
  } catch (error) {
    return answer(error.status ?? 400, { error: 'BoredSquad couldn’t read that score, so it wasn’t saved.' });
  }
  const note = readStart(secret, sent.run, user, id);
  if (!note) return answer(400, { error: 'That game started too long ago, or on another account, so it wasn’t saved.' });
  const problem = Number.isSafeInteger(sent.score) && sent.score > 0 ? rules[id].problem(sent, note, Date.now() - note.at) : 'That score isn’t possible, so it wasn’t saved.';
  if (problem) return answer(400, { error: problem });
  return answer(200, await store.addSolo(id, user.id, sent.score, kind));
}

/**
 * The key that shows a score came from one of our games and not from someone making it up.
 * On your own computer the games read it from this file. Online, set BOREDSQUAD_KEY to
 * the same long random text on the site and on each game.
 */
async function findGameKey() {
  if (process.env.BOREDSQUAD_KEY) return process.env.BOREDSQUAD_KEY;
  const path = join(DATA, 'game-key.txt');
  try {
    return (await readFile(path, 'utf8')).trim();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const key = newToken();
    await writeFile(path, key, { mode: 0o600 });
    return key;
  }
}

/**
 * POST /api/results, with "Authorization: Bearer <key>"
 *   { game: 'ugly-duckling', match: 'any unique text', players: [{ points: 12, pass: '…' or null }] }
 * Everyone who finished is listed, so places are right. Only the ones with a pass are saved.
 */
async function takeResults(request, response) {
  const answer = answerer(response);
  if (!same(request.headers.authorization, `Bearer ${gameKey}`)) return answer(401, { error: 'Wrong key' });

  let body;
  try {
    body = JSON.parse(await readBody(request, 64 * 1024));
  } catch (error) {
    return answer(error.status ?? 400, { error: 'Couldn’t read that' });
  }
  const { game, match, players } = body ?? {};
  const makesSense = games.some((g) => g.id === game)
    && typeof match === 'string' && match.length > 0 && match.length <= 100
    && Array.isArray(players) && players.length > 1 && players.length <= 100
    && players.every((p) => Number.isInteger(p?.points) && Math.abs(p.points) <= 1_000_000);
  if (!makesSense) return answer(400, { error: 'Those results don’t make sense' });

  const secret = await store.secret();
  const rows = new Map();
  for (const { pass, points } of players) {
    const user = await store.userById(readPass(secret, pass, game));
    // Someone logged in on two phones in one game gets the better score, once.
    if (!user || rows.get(user.id)?.points >= points) continue;
    rows.set(user.id, { userId: user.id, points, place: 1 + players.filter((p) => p.points > points).length, players: players.length });
  }
  if (rows.size) await store.addResults(game, match, [...rows.values()]);
  return answer(200, { saved: rows.size });
}

// ---------------------------------------------------------------- starting up

server.on('error', (error) => {
  if (error.code !== 'EADDRINUSE') throw error;
  console.error(`Port ${PORT} is already in use. Close whatever is using it, or set PORT to another number.`);
  process.exit(1);
});

server.listen(PORT, () => {
  // Home Wi-Fi is nearly always 192.168.… or 10.…; the rest tend to be VPNs and virtual machines.
  const addresses = Object.values(networkInterfaces()).flat().filter((net) => net.family === 'IPv4' && !net.internal).map((net) => net.address);
  const wifi = addresses.find((a) => a.startsWith('192.168.')) ?? addresses.find((a) => a.startsWith('10.')) ?? addresses[0];
  console.log(`
BoredSquad is running.

  On this computer    http://localhost:${PORT}
  On a phone          ${wifi ? `http://${wifi}:${PORT}  (same Wi-Fi)` : 'connect this computer to Wi-Fi first'}

Press Ctrl+C to stop.
`);
});
