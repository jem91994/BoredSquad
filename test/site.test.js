import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = 4872;
const SITE = `http://127.0.0.1:${PORT}`;
const KEY = 'test-key';
let folder;
let server;

async function start() {
  server = spawn(process.execPath, ['server.js'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, PORT: String(PORT), DATA_DIR: folder, BOREDSQUAD_KEY: KEY, UGLY_DUCKLING_URL: 'https://duck.example' },
  });
  server.stderr.pipe(process.stderr);
  await once(server.stdout, 'data');
}
async function stop() {
  server.kill();
  await once(server, 'exit');
}
before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'boredsquad-'));
  await start();
});
after(async () => {
  await stop();
  await rm(folder, { recursive: true });
});

/** A browser that keeps its cookie. */
function browser() {
  let cookie = '';
  const go = async (path, options = {}) => {
    const response = await fetch(SITE + path, { redirect: 'manual', ...options, headers: { cookie, ...options.headers } });
    const set = response.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: response.status, to: response.headers.get('location'), set, text: await response.text() };
  };
  const send = (path, fields, origin = SITE) => go(path, { method: 'POST', body: new URLSearchParams(fields), headers: { origin } });
  return { go, send };
}
async function member(name) {
  const me = browser();
  assert.equal((await me.send('/signup', { name, password: 'correct horse' })).status, 303);
  me.pass = (await me.go('/play/ugly-duckling')).to.split('#pass=')[1];
  return me;
}
const results = (body, key = KEY) => fetch(`${SITE}/api/results`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body) });

test('signing up, logging out and logging back in', async () => {
  const sam = browser();
  const joined = await sam.send('/signup', { name: 'Sam', password: 'correct horse' });
  assert.equal(joined.to, '/players/Sam');
  assert.match(joined.set, /HttpOnly; SameSite=Lax/);
  assert.match((await sam.go('/')).text, /href="\/players\/Sam"/);
  await sam.send('/logout', {});
  assert.match((await sam.go('/')).text, /Log in/);
  assert.equal((await sam.send('/login', { name: 'sam', password: 'wrong horse' })).status, 401);
  assert.equal((await sam.send('/login', { name: 'sam', password: 'correct horse', next: '/leaderboard' })).to, '/leaderboard');
  assert.equal((await browser().send('/signup', { name: 'SAM', password: 'correct horse' })).status, 409);
});

test('bad names, short passwords and other people’s redirects are refused', async () => {
  const b = browser();
  for (const name of ['ab', 'has space', '<b>x</b>', 'x'.repeat(17)]) assert.equal((await b.send('/signup', { name, password: 'correct horse' })).status, 400);
  assert.equal((await b.send('/signup', { name: 'Shorty', password: '1234567' })).status, 400);
  assert.ok(!(await b.send('/signup', { name: '"><script>', password: 'x' })).text.includes('<script>'));
  await member('Nexty');
  for (const next of ['https://evil.example', '//evil.example', '/\\evil.example']) {
    assert.equal((await browser().send('/login', { name: 'Nexty', password: 'correct horse', next })).to, '/');
  }
});

test('forms sent from another website do nothing', async () => {
  const mia = await member('Mia');
  assert.equal((await mia.send('/logout', {}, 'https://evil.example')).status, 403);
  assert.equal((await mia.send('/logout', {}, 'http://127.0.0.1:3100')).status, 403);
  assert.equal((await mia.go('/logout', { method: 'POST' })).status, 403);
  assert.equal((await mia.go('/settings')).status, 200);
});

test('guessing at a password is cut off, even once it’s right', async () => {
  await member('Vera');
  const b = browser();
  for (let i = 0; i < 10; i++) assert.equal((await b.send('/login', { name: 'Vera', password: `guess ${i}` })).status, 401);
  assert.equal((await b.send('/login', { name: 'vera', password: 'correct horse' })).status, 429);
});

test('guests go straight to a game, and members bring a pass', async () => {
  const guest = browser();
  assert.equal((await guest.go('/play/ugly-duckling')).to, 'https://duck.example/#guest');
  assert.equal((await guest.go('/play/ugly-duckling?room=bcdf')).to, 'https://duck.example/BCDF#guest');
  assert.equal((await guest.go('/play/ugly-duckling?login&room=BCDF')).to, `/login?next=${encodeURIComponent('/play/ugly-duckling?login&room=BCDF')}`);
  const ola = await member('Ola');
  assert.match((await ola.go('/play/ugly-duckling?login&room=BCDF')).to, /^https:\/\/duck\.example\/BCDF#pass=/);
});

test('scores need the key and a real pass, count guests for places, and only count once', async () => {
  const [ana, ben] = [await member('Ana'), await member('Ben')];
  const players = [{ points: 9, pass: null }, { points: 7, pass: ana.pass }, { points: 2, pass: ben.pass }, { points: 5, pass: `${ben.pass}x` }, { points: 1, pass: ana.pass }];
  assert.equal((await results({ game: 'ugly-duckling', match: 'm1', players }, 'guess')).status, 401);
  assert.equal((await results({ game: 'nope', match: 'm1', players })).status, 400);
  assert.equal((await results({ game: 'ugly-duckling', match: 'm1', players: [{ points: 'lots' }, { points: 1 }] })).status, 400);
  assert.deepEqual(await (await results({ game: 'ugly-duckling', match: 'm1', players })).json(), { saved: 2 });
  await results({ game: 'ugly-duckling', match: 'm1', players });
  await results({ game: 'contact', match: 'm2', players }); // a pass is only good for its own game
  await results({ game: 'ugly-duckling', match: 'm3', players: [{ points: 6, pass: ben.pass }, { points: 0, pass: null }] });

  const board = (await browser().go('/leaderboard/ugly-duckling')).text.replace(/<[^>]+>|\s+/g, ' ').replace(/ +/g, ' ');
  assert.match(board, /1 Ben 8 1 2 2 Ana 7 0 1 /);
  assert.match((await ben.go('/players/ana')).text, /2nd of 5/);
  assert.match((await browser().go('/leaderboard/contact')).text, /Nobody’s on the board yet/);
});

test('accounts and scores survive a restart, and nothing secret is stored as it is', async () => {
  const kit = await member('Kit');
  await results({ game: 'ugly-duckling', match: 'k1', players: [{ points: 3, pass: kit.pass }, { points: 0, pass: null }] });
  await stop();
  const saved = await readFile(join(folder, 'boredsquad.json'), 'utf8');
  assert.ok(!saved.includes('correct horse'));
  await start();
  assert.equal((await kit.go('/settings')).status, 200);
  assert.match((await browser().go('/leaderboard/ugly-duckling')).text, /Kit/);
});

test('changing a password logs out other devices, and deleting an account takes its scores', async () => {
  const [kim, phone] = [await member('Kim'), browser()];
  await phone.send('/login', { name: 'Kim', password: 'correct horse' });
  await results({ game: 'ugly-duckling', match: 'q1', players: [{ points: 3, pass: kim.pass }, { points: 0, pass: null }] });
  assert.equal((await kim.send('/settings/password', { current: 'nope nope', password: 'battery staple' })).status, 401);
  assert.equal((await kim.send('/settings/password', { current: 'correct horse', password: 'battery staple' })).to, '/settings?done');
  assert.equal((await phone.go('/settings')).to, '/login?next=/settings');
  assert.equal((await kim.send('/settings/delete', { current: 'battery staple' })).to, '/');
  assert.equal((await kim.go('/players/Kim')).status, 404);
  assert.ok(!(await browser().go('/leaderboard/ugly-duckling')).text.includes('Kim'));
});

test('nothing outside the public folder is served, and odd addresses don’t break it', async () => {
  for (const path of ['/data/boredsquad.json', '/%2e%2e%2fstore.js', '/..%2fdata%2fgame-key.txt', '/constructor', '/%zz', '/images', '/players', '/play/nope', '/leaderboard/nope', '/x.js']) {
    assert.equal((await browser().go(path)).status, 404, path);
  }
});
