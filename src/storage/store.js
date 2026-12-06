import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

export function requireThat(value, message) {
  if (!value) throw new Error(message);
}

export class Store {
  constructor(file) {
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS records (
        kind TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL,
        PRIMARY KEY(kind,id)
      ) WITHOUT ROWID;`);
    this.read = this.db.prepare('SELECT body FROM records WHERE kind=? AND id=?');
    this.list = this.db.prepare('SELECT body FROM records WHERE kind=? ORDER BY id');
    this.write = this.db.prepare(
      'INSERT INTO records VALUES (?,?,?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body',
    );
    this.active = this.db.prepare(
      "SELECT body FROM records WHERE kind=? AND COALESCE(json_extract(body,'$.synced'),0)=0 ORDER BY id",
    );
    this.db.exec(
      "CREATE INDEX IF NOT EXISTS work_records ON records(kind,id) WHERE COALESCE(json_extract(body,'$.synced'),0)=0",
    );
    this.remove = this.db.prepare('DELETE FROM records WHERE kind=? AND id=?');
  }
  work(kind) {
    return this.active.all(kind).map((row) => JSON.parse(row.body));
  }
  get(kind, id) {
    const row = this.read.get(kind, id);
    return row && JSON.parse(row.body);
  }
  all(kind) {
    return this.list.all(kind).map((row) => JSON.parse(row.body));
  }
  put(kind, value) {
    this.write.run(kind, value.id, JSON.stringify(value));
    return value;
  }
  del(kind, id) {
    this.remove.run(kind, id);
  }
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  meta(key, fallback) {
    return this.get('meta', key)?.value ?? fallback;
  }
  set(key, value) {
    this.put('meta', { id: key, value });
  }
  notice(channel, content, users = [], roles = []) {
    return this.put('outbox', {
      id: randomUUID(),
      channel,
      content,
      users,
      roles,
      created: Date.now(),
    });
  }
  player(id) {
    const p = this.get('player', id);
    requireThat(p, 'Player has no verified profile.');
    return p;
  }
  dirtyBoard() {
    this.set('boardRevision', this.meta('boardRevision', 0) + 1);
    this.set('renderAfter', Date.now() + 5000);
  }
  updatePoints(id, delta) {
    requireThat(Number.isSafeInteger(delta), 'Invalid points.');
    const p = this.player(id);
    const total = Math.max(0, p.points + delta);
    requireThat(Number.isSafeInteger(total), 'Points exceed the supported range.');
    p.points = total;
    this.put('player', p);
    this.dirtyBoard();
    return p;
  }
  ranking() {
    return this.all('player').sort(
      (a, b) =>
        b.points - a.points || b.wins - a.wins || a.losses - b.losses || a.id.localeCompare(b.id),
    );
  }
  season() {
    return this.meta('season', { num: 0, phase: 'off', counter: 0 });
  }
}
