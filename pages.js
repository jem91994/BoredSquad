// Builds the pages. The frame around them is views/layout.html and the words on the
// home page are in views/home.html. The rest are short enough to live here.

import { readFile } from 'node:fs/promises';
import { won } from './store.js';

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const number = (n) => n.toLocaleString('en');
const plural = (n, word) => `${number(n)} ${word}${n === 1 ? '' : 's'}`;
const profile = (name) => `/players/${encodeURIComponent(name)}`;

const view = (name) => readFile(new URL(`./views/${name}.html`, import.meta.url), 'utf8');
/** Fills in the {{NAMES}} in one of the views. */
const fill = (html, values) => html.replace(/\{\{([A-Z]+)\}\}/g, (_, key) => values[key]);

async function layout(user, title, main) {
  const account = user
    ? `<a class="me" href="${profile(user.name)}">${escape(user.name)}</a>`
    : '<a href="/login">Log in</a>';
  return fill(await view('layout'), { TITLE: title ? `${escape(title)} · BoredSquad` : 'BoredSquad', ACCOUNT: account, MAIN: main });
}

// ---------------------------------------------------------------- home and messages

const tile = (game) => `
          <li class="game">
            <img src="${escape(game.art)}" alt="" width="600" height="400" />
            <h3>${escape(game.name)}</h3>
            <p>${escape(game.blurb)}</p>
            <div class="game-foot">
              <span>${escape(game.players)}</span>
              <a class="button" href="/play/${escape(game.id)}" aria-label="Play ${escape(game.name)}">Play</a>
            </div>
          </li>`;

export async function home(user, games) {
  return layout(user, '', fill(await view('home'), { GAMES: games.map(tile).join('') }));
}

export function message(user, title, text) {
  return layout(user, title, `
      <section class="page">
        <h1>${escape(title)}</h1>
        <p class="lead">${escape(text)}</p>
        <a class="button large" href="/#games">See all games</a>
      </section>`);
}

// ---------------------------------------------------------------- logging in and signing up

const problemLine = (problem) => (problem ? `<p class="problem" role="alert">${escape(problem)}</p>` : '');
const nextField = (next) => (next ? `<input type="hidden" name="next" value="${escape(next)}" />` : '');
const withNext = (path, next) => escape(next ? `${path}?next=${encodeURIComponent(next)}` : path);

const nameField = (name) => `
          <label>Username
            <input name="name" value="${escape(name)}" required maxlength="16" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" />
          </label>`;
const passwordField = (label, field, autocomplete, hint = '') => `
          <label>${label}
            <input name="${field}" type="password" required maxlength="200" autocomplete="${autocomplete}" />
            ${hint && `<small>${hint}</small>`}
          </label>`;

export function login(user, { name = '', next = '', problem } = {}) {
  return layout(user, 'Log in', `
      <section class="page narrow">
        <h1>Log in</h1>
        <form method="post" action="/login">
          ${problemLine(problem)}${nextField(next)}${nameField(name)}${passwordField('Password', 'password', 'current-password')}
          <button class="button large">Log in</button>
        </form>
        <p>New here? <a class="link" href="${withNext('/signup', next)}">Create an account</a></p>
      </section>`);
}

export function signup(user, { name = '', next = '', problem } = {}) {
  return layout(user, 'Create an account', `
      <section class="page narrow">
        <h1>Create an account</h1>
        <p class="lead">You don’t need one to play. It saves your scores and puts you on the leaderboards, where anyone can see your username.</p>
        <form method="post" action="/signup">
          ${problemLine(problem)}${nextField(next)}${nameField(name)}${passwordField('Password', 'password', 'new-password', 'At least 8 characters. We can’t reset it if you forget it, so save it somewhere.')}
          <button class="button large">Create account</button>
        </form>
        <p>Already have one? <a class="link" href="${withNext('/login', next)}">Log in</a></p>
      </section>`);
}

// ---------------------------------------------------------------- leaderboards

const SHOWN = 50;

export function leaderboard(user, games, game, rows) {
  const tabs = games.map((g) => `<a href="/leaderboard/${escape(g.id)}"${g === game ? ' aria-current="page"' : ''}>${escape(g.name)}</a>`).join('');
  const line = (row) => `
            <tr${row.userId === user?.id ? ' class="you"' : ''}>
              <td>${row.rank}</td>
              <th scope="row"><a href="${profile(row.name)}">${escape(row.name)}</a></th>
              <td>${number(row.points)}</td><td>${number(row.wins)}</td><td>${number(row.played)}</td>
            </tr>`;
  const mine = rows.slice(SHOWN).filter((row) => row.userId === user?.id);
  const table = `
        <table class="board">
          <thead><tr><th scope="col"><span class="hidden">Rank</span></th><th scope="col">Player</th><th scope="col">Points</th><th scope="col">Wins</th><th scope="col">Games</th></tr></thead>
          <tbody>${[...rows.slice(0, SHOWN), ...mine].map(line).join('')}
          </tbody>
        </table>`;
  const empty = game.savesScores
    ? `<div class="empty"><h2>Nobody’s on the board yet</h2><p>Finish a game of ${escape(game.name)} while you’re logged in to be the first.</p><a class="button" href="/play/${escape(game.id)}">Play ${escape(game.name)}</a></div>`
    : `<div class="empty"><h2>No scores for ${escape(game.name)} yet</h2><p>${escape(game.name)} doesn’t save scores to BoredSquad so far. You can still play it.</p><a class="button" href="/play/${escape(game.id)}">Play ${escape(game.name)}</a></div>`;
  return layout(user, `${game.name} leaderboard`, `
      <section class="page">
        <h1>Leaderboard</h1>
        <nav class="tabs" aria-label="Games">${tabs}</nav>
        ${rows.length ? table : empty}
        ${user || !game.savesScores ? '' : `<p>Playing as a guest is fine, but your scores aren’t kept. <a class="link" href="/signup">Create an account</a></p>`}
      </section>`);
}

// ---------------------------------------------------------------- profiles

const date = (time, options) => new Date(time).toLocaleDateString('en', options);
const ordinal = (n) => `${n}${{ one: 'st', two: 'nd', few: 'rd' }[new Intl.PluralRules('en', { type: 'ordinal' }).select(n)] ?? 'th'}`;

export function player(user, person, games, stats, recent) {
  const named = new Map(games.map((game) => [game.id, game.name]));
  const own = user?.id === person.id;
  const cards = stats.map(({ game, row }) => `
          <li>
            <h2><a href="/leaderboard/${escape(game.id)}">${escape(game.name)}</a></h2>
            <p>${ordinal(row.rank)} on the leaderboard</p>
            <dl><div><dt>Points</dt><dd>${number(row.points)}</dd></div><div><dt>Wins</dt><dd>${number(row.wins)}</dd></div><div><dt>Games</dt><dd>${number(row.played)}</dd></div><div><dt>Best</dt><dd>${number(row.best)}</dd></div></dl>
          </li>`).join('');
  const history = recent.map((result) => `
          <li><span>${escape(named.get(result.game) ?? result.game)}<small>${date(result.at, { month: 'short', day: 'numeric' })}</small></span><span>${won(result) ? 'Won' : ordinal(result.place)} of ${result.players}</span><b>${plural(result.points, 'point')}</b></li>`).join('');
  return layout(user, person.name, `
      <section class="page">
        <h1 class="name">${escape(person.name)}</h1>
        <p class="lead">Joined ${date(person.joined, { month: 'long', year: 'numeric' })}</p>
        ${stats.length
          ? `<ul class="stats">${cards}</ul><h2 class="sub">Latest games</h2><ul class="history">${history}</ul>`
          : `<div class="empty"><h2>No finished games yet</h2><p>${own ? 'Your scores will show up here once you finish a game.' : 'Their scores will show up here.'}</p>${own ? '<a class="button" href="/#games">Pick a game</a>' : ''}</div>`}
        ${own ? '<div class="row"><a class="button plain" href="/settings">Account settings</a><form method="post" action="/logout"><button class="button plain">Log out</button></form></div>' : ''}
      </section>`);
}

export function settings(user, { problem, wrong, done } = {}) {
  return layout(user, 'Account settings', `
      <section class="page narrow">
        <h1>Account settings</h1>
        <h2 class="sub">Change your password</h2>
        <form method="post" action="/settings/password">
          ${done ? '<p class="done" role="status">Password changed. Your other devices have been logged out.</p>' : ''}${problemLine(problem)}
          <input type="hidden" name="username" value="${escape(user.name)}" autocomplete="username" />
          ${passwordField('Current password', 'current', 'current-password')}${passwordField('New password', 'password', 'new-password', 'At least 8 characters.')}
          <button class="button">Change password</button>
        </form>
        <h2 class="sub">Delete your account</h2>
        <p>This removes your account and all your scores for good.</p>
        <form method="post" action="/settings/delete">
          ${problemLine(wrong)}${passwordField('Password', 'current', 'current-password')}
          <button class="button danger">Delete my account</button>
        </form>
      </section>`);
}
