// Where accounts and scores are kept. For now that's one file on this computer,
// data/boredsquad.json, read once at the start and rewritten after every change.
//
// Nothing outside this file knows that. To move to a hosted database, write another
// class with the same methods and open that one in server.js instead.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { dirname } from 'node:path';

const EMPTY = { version: 1, secret: null, users: [], sessions: [], results: [] };

export class FileStore {
  static async open(path) {
    let data = structuredClone(EMPTY);
    try {
      data = JSON.parse(await readFile(path, 'utf8'));
    } catch (error) {
      // A damaged file is left alone, so nobody's scores get written over.
      if (error.code !== 'ENOENT') throw new Error(`Couldn’t read ${path}: ${error.message}`);
      await mkdir(dirname(path), { recursive: true });
    }
    const store = new FileStore(path, data);
    if (!data.secret) {
      data.secret = randomBytes(32).toString('base64url');
      await store.save();
    }
    return store;
  }

  constructor(path, data) {
    this.path = path;
    this.data = data;
    this.writing = null; // the write that's happening now
    this.next = null; //    the one after it, which will include every change made meanwhile
  }

  save() {
    this.next ??= (this.writing ?? Promise.resolve()).catch(() => {}).then(() => {
      this.writing = this.next;
      this.next = null;
      return this.write();
    });
    return this.next;
  }

  /** Writes a new file and swaps it in, so a crash halfway can't damage the old one. */
  async write() {
    const spare = `${this.path}.new`;
    await writeFile(spare, JSON.stringify(this.data), { mode: 0o600 });
    for (let tries = 0; ; tries++) {
      try {
        await rename(spare, this.path);
        return;
      } catch (error) {
        // Windows refuses for a moment while a virus scanner has the file open.
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || tries === 5) throw error;
        await new Promise((resolve) => setTimeout(resolve, 50 * 2 ** tries));
      }
    }
  }

  /** Signs the passes that games use to say who's playing. */
  async secret() {
    return this.data.secret;
  }

  // -------------------------------------------------------------- people

  async userById(id) {
    return this.data.users.find((user) => user.id === id) ?? null;
  }

  async userByName(name) {
    const wanted = String(name).toLowerCase();
    return this.data.users.find((user) => user.name.toLowerCase() === wanted) ?? null;
  }

  /** Returns null if the name is taken. */
  async createUser(name, password) {
    if (await this.userByName(name)) return null;
    const user = { id: randomUUID(), name, password, joined: Date.now() };
    this.data.users.push(user);
    await this.save();
    return user;
  }

  async setPassword(userId, password) {
    (await this.userById(userId)).password = password;
    await this.save();
  }

  /** Takes their sessions and scores with them. */
  async deleteUser(userId) {
    this.data.users = this.data.users.filter((user) => user.id !== userId);
    this.data.sessions = this.data.sessions.filter((session) => session.userId !== userId);
    this.data.results = this.data.results.filter((result) => result.userId !== userId);
    await this.save();
  }

  // -------------------------------------------------------------- who's logged in

  async addSession(key, userId, expires) {
    this.data.sessions = this.data.sessions.filter((session) => session.expires > Date.now());
    this.data.sessions.push({ key, userId, expires });
    await this.save();
  }

  async userBySession(key) {
    const session = this.data.sessions.find((s) => s.key === key && s.expires > Date.now());
    return session ? this.userById(session.userId) : null;
  }

  async deleteSession(key) {
    this.data.sessions = this.data.sessions.filter((session) => session.key !== key);
    await this.save();
  }

  async deleteSessionsOf(userId) {
    this.data.sessions = this.data.sessions.filter((session) => session.userId !== userId);
    await this.save();
  }

  // -------------------------------------------------------------- scores

  /**
   * One finished game: [{ userId, points, place, players }] for each member who played.
   * Does nothing if this match is already in, so a game can safely send it twice.
   */
  async addResults(game, match, rows) {
    if (this.data.results.some((result) => result.match === match && result.game === game)) return;
    const at = Date.now();
    for (const row of rows) this.data.results.push({ game, match, at, ...row });
    await this.save();
  }

  /**
   * A single player score. Only their best one is kept, since a game can be over in seconds.
   * Returns the best one, and whether this was it.
   */
  async addSolo(game, userId, points, { lowest = false } = {}) {
    const old = this.data.results.find((result) => result.game === game && result.userId === userId);
    if (old && !better(points, old.points, lowest)) return { best: old.points, record: false };
    this.data.results = this.data.results.filter((result) => result !== old);
    this.data.results.push({ game, at: Date.now(), userId, points });
    await this.save();
    return { best: points, record: true };
  }

  /** Everyone's best single game, best first. Nothing is added up. Ties share a rank. */
  async leaderboard(game, { lowest = false } = {}) {
    const names = new Map(this.data.users.map((user) => [user.id, user.name]));
    const rows = new Map();
    for (const result of this.data.results) {
      if (result.game !== game) continue;
      const { userId, points, at } = result;
      if (rows.has(userId) && !better(points, rows.get(userId).best, lowest)) continue;
      rows.set(userId, { userId, name: names.get(userId), best: points, at });
    }
    const list = [...rows.values()].sort((a, b) => (lowest ? a.best - b.best : b.best - a.best) || a.at - b.at);
    list.forEach((row, i) => {
      row.rank = list[i - 1]?.best === row.best ? list[i - 1].rank : i + 1;
    });
    return list;
  }

  async recentResults(userId, limit) {
    return this.data.results.filter((result) => result.userId === userId).slice(-limit).reverse();
  }
}

const better = (a, b, lowest) => (lowest ? a < b : a > b);

/** First place with nothing isn't a win. */
export const won = ({ place, points }) => place === 1 && points > 0;
