import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { countTurns, scramble, solves } from '../cube.js';
import { mostCleared, rules } from '../solo.js';

const PORT = 4872;
const SITE = `http://127.0.0.1:${PORT}`;
const KEY = 'test-key';
let folder;
let server;

async function start() {
  server = spawn(process.execPath, ['server.js'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, PORT: String(PORT), DATA_DIR: folder, GAMES_DIR: folder, BOREDSQUAD_KEY: KEY, UGLY_DUCKLING_URL: 'https://duck.example' },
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
  await mkdir(join(folder, 'PaperAirplane', '.git'), { recursive: true });
  for (const name of ['index.html', 'game.js', 'README.md', '.git/config', '.git/x.js']) await writeFile(join(folder, 'PaperAirplane', name), `this is ${name}`);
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
  // Ben has more in total, but Ana had the better game.
  assert.match(board, /1 Ana 7 \w+ \d+ 2 Ben 6 \w+ \d+ /);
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

// ---------------------------------------------------------------- single player games

const undo = (turns) => turns.match(/.../g).reverse().map((turn) => turn.slice(0, 2) + (4 - turn[2])).join('');
async function soloist(name, game) {
  const me = await member(name);
  me.ask = async (action, body, origin = SITE) => {
    const { status, text } = await me.go(`/api/solo/${game}${action}`, body && { method: 'POST', body: JSON.stringify(body), headers: { origin } });
    return { status, ...JSON.parse(text) };
  };
  return me;
}

test('single player games are served from their folder, but only their web files', async () => {
  const b = browser();
  assert.equal((await b.go('/play/paper-dive')).to, '/games/paper-dive/');
  assert.equal((await b.go('/games/paper-dive')).to, '/games/paper-dive/');
  assert.equal((await b.go('/games/paper-dive/')).text, 'this is index.html');
  assert.equal((await b.go('/games/paper-dive/game.js')).text, 'this is game.js');
  for (const path of ['README.md', '.git/config', '.git/x.js', '%2egit/x.js', 'x%2f..%2f..%2fgame-key.txt', '%2e%2e%2fboredsquad.json']) {
    assert.equal((await b.go(`/games/paper-dive/${path}`)).status, 404, path);
  }
  assert.equal((await b.go('/games/contact/')).status, 404);
  assert.match((await b.go('/play/rubiks-cube')).text, /ToyPuzzle, belongs next to BoredSquad’s/);
});

test('only a player’s best single player score is kept, and it’s there next time', async () => {
  const deb = await soloist('Deb', 'paper-dive');
  assert.deepEqual(await deb.ask(''), { status: 200, name: 'Deb', best: null });
  const { run } = await deb.ask('/start', {});
  assert.deepEqual(await deb.ask('/finish', { run, score: 1 }), { status: 200, best: 1, record: true });
  assert.deepEqual(await deb.ask('/finish', { run, score: 2 }), { status: 200, best: 2, record: true });
  assert.deepEqual(await deb.ask('/finish', { run, score: 1 }), { status: 200, best: 2, record: false });
  await deb.send('/logout', {});
  assert.deepEqual(await deb.ask(''), { status: 200, name: null, best: null });
  await deb.send('/login', { name: 'Deb', password: 'correct horse' });
  assert.equal((await deb.ask('')).best, 2);
  assert.match((await deb.go('/players/Deb')).text, /Personal best<\/span><b>2 cleared/);
});

test('single player scores that couldn’t have happened are turned away', async () => {
  const [eve, fay] = [await soloist('Eve', 'paper-dive'), await soloist('Fay', 'paper-dive')];
  const { run } = await eve.ask('/start', {});
  for (const score of [50, 0, -1, 1.5, '1', null]) assert.equal((await eve.ask('/finish', { run, score })).status, 400, String(score));
  assert.equal((await eve.ask('/finish', { score: 1 })).status, 400);
  assert.equal((await eve.ask('/finish', { run: `${run}x`, score: 1 })).status, 400);
  assert.equal((await fay.ask('/finish', { run, score: 1 })).status, 400); // someone else's game
  assert.equal((await eve.ask('/finish', { run: eve.pass, score: 1 })).status, 400);
  assert.equal((await eve.ask('/finish', { run, score: 1 }, 'https://evil.example')).status, 403);
  assert.equal((await browser().send('/api/solo/paper-dive/start', {})).status, 401);
  assert.equal((await eve.ask('')).best, null);
  assert.deepEqual([0, 1000, 10_000, 3_600_000].map(mostCleared), [0, 0, 14, 400]);
});

test('a cube time only counts with turns that solve the scramble it was given', async () => {
  const gus = await soloist('Gus', 'rubiks-cube');
  const { run, scramble: given } = await gus.ask('/start', {});
  const turns = undo(given);
  assert.equal((await gus.ask('/finish', { run, score: 6000, turns })).status, 400); // 6 seconds haven't gone by
  const { problem } = rules['rubiks-cube'];
  const note = { scramble: given };
  assert.equal(problem({ score: 42_000, turns }, note, 60_000), undefined);
  assert.equal(problem({ score: 42_000, turns: `${turns}071` }, note, 60_000), undefined); // held another way up
  for (const wrong of [undefined, '', 'R U', turns.slice(3), `${turns}041`]) assert.match(problem({ score: 42_000, turns: wrong }, note, 60_000), /don’t solve/);
  for (const score of [4999, 63_000]) assert.match(problem({ score, turns }, note, 60_000), /isn’t possible/);
  assert.match(problem({ score: 6000, turns: turns + '041043'.repeat(100) }, note, 60_000), /isn’t possible/); // 222 turns in 6 seconds
});

test('turning a cube', () => {
  const [right, up] = ['043', '143'];
  const [back, down] = [undo(right), undo(up)];
  assert.ok(solves((right + up + back + down).repeat(6)));
  assert.ok(!solves((right + up + back + down).repeat(5)));
  assert.equal(countTurns(`${right}071${up}`), 2);
  for (let i = 0; i < 20; i++) assert.ok(!solves(scramble()));
});

test('the fastest time leads the cube’s leaderboard', async () => {
  const [hal, ida] = [await soloist('Hal', 'rubiks-cube'), await soloist('Ida', 'rubiks-cube')];
  const [a, b] = [await hal.ask('/start', {}), await ida.ask('/start', {})];
  await new Promise((resolve) => setTimeout(resolve, 3600));
  assert.equal((await hal.ask('/finish', { run: a.run, score: 5432, turns: undo(a.scramble) })).record, true);
  assert.equal((await ida.ask('/finish', { run: b.run, score: 5100, turns: undo(b.scramble) })).record, true);
  const board = (await browser().go('/leaderboard/rubiks-cube')).text.replace(/<[^>]+>|\s+/g, ' ').replace(/ +/g, ' ');
  assert.match(board, /Fastest solve Date 1 Ida 0:05\.10 \w+ \d+ 2 Hal 0:05\.43 /);
});
