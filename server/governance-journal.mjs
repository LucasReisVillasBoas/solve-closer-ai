import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { queryJournal } from './governance-query.mjs';

const defaultDirectory = fileURLToPath(new URL('../.local/governance/', import.meta.url));
const day = 86_400_000;

function integerOption(value, fallback, min, max) {
  if (value === undefined || value === '') return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new Error('Parâmetro de governança inválido.');
  return number;
}

export function positiveInt(value, fallback, max) {
  return integerOption(value, fallback, 1, max);
}

export function openJournal(env, remote, { directory = defaultDirectory, now = Date.now } = {}) {
  const scope = [env.SOLVE_SUPABASE_URL, env.SOLVE_SUPABASE_ORG_ID || 'local', env.SOLVE_GOVERNANCE_ENVIRONMENT || 'local'];
  const basename = createHash('sha256').update(JSON.stringify(scope)).digest('hex') + '.sqlite';
  const owner = randomUUID();
  const maxPending = positiveInt(env.SOLVE_GOVERNANCE_QUEUE_LIMIT, 10000, 1000000);
  const metadataDays = positiveInt(env.SOLVE_GOVERNANCE_METADATA_DAYS, 30, 3650);
  const payloadDays = integerOption(env.SOLVE_GOVERNANCE_PAYLOAD_DAYS, Math.min(7,metadataDays), 0, metadataDays);
  if (directory !== ':memory:') mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(directory === ':memory:' ? directory : join(directory, basename));
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY, started TEXT NOT NULL, revision INTEGER NOT NULL,
      meta TEXT NOT NULL, request TEXT, response TEXT, pending INTEGER NOT NULL,
      owner TEXT NOT NULL, pid INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS events_time ON events(started DESC,id DESC);
    CREATE INDEX IF NOT EXISTS events_outbox ON events(pending,started,id);
    CREATE INDEX IF NOT EXISTS events_reserved ON events(id) WHERE pending=1 OR revision=1;
    CREATE TABLE IF NOT EXISTS health (id INTEGER PRIMARY KEY CHECK(id=1), last_confirmed TEXT);
    INSERT OR IGNORE INTO health VALUES (1,NULL);
    CREATE TABLE IF NOT EXISTS ingest_gaps (id INTEGER PRIMARY KEY CHECK(id=1), expired_pending INTEGER NOT NULL,
      last_expired_at TEXT, last_write_failure_at TEXT);
    INSERT OR IGNORE INTO ingest_gaps VALUES (1,0,NULL,NULL);
  `);
  const insert = db.prepare(`INSERT INTO events VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, meta=excluded.meta,
    request=excluded.request,response=excluded.response,pending=excluded.pending
    WHERE excluded.revision > events.revision`);
  const pending = db.prepare('SELECT count(*) AS n, min(started) AS oldest FROM events WHERE pending=1');
  const reserved = db.prepare('SELECT count(*) AS n FROM events WHERE pending=1 OR revision=1');
  const revisionOf = db.prepare('SELECT revision FROM events WHERE id=?');
  const batch = db.prepare('SELECT * FROM events WHERE pending=1 AND started>? ORDER BY started,id LIMIT 25');
  const ack = db.prepare('UPDATE events SET pending=0 WHERE id=? AND revision=?');
  let flushPromise, closePromise, unavailable = false, capacityExceeded = false, closed = false, closing = false, lastSweep = -Infinity;
  let lastWriteFailureAt = null;
  let nextDeliveryAt = 0, deliveryDelay = 5000;
  const expired = JSON.stringify({ bodyState: 'expired', body: null, headers: {}, query: {}, bytes: null });
  function cutoff(days) { return new Date(now() - days * day).toISOString(); }

  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function sweep(force = false) {
    if (!force && now() - lastSweep < 60_000) return;
    transaction(() => {
      const lost = db.prepare('SELECT count(*) AS n FROM events WHERE (pending=1 OR (?=1 AND revision=1)) AND started <= ?')
        .get(remote ? 1 : 0, cutoff(metadataDays)).n;
      if (lost) db.prepare('UPDATE ingest_gaps SET expired_pending=expired_pending+?,last_expired_at=? WHERE id=1')
        .run(lost, new Date(now()).toISOString());
      db.prepare('DELETE FROM events WHERE started <= ?').run(cutoff(metadataDays));
      db.prepare('UPDATE events SET request=?,response=? WHERE started <= ? AND (request IS NOT ? OR response IS NOT ?)')
        .run(expired, expired, cutoff(payloadDays), expired, expired);
      const owners = db.prepare('SELECT DISTINCT pid,owner FROM events WHERE revision=1').all();
      for (const previous of owners) {
        if (previous.owner === owner) continue;
        try { process.kill(previous.pid, 0); }
        catch (error) { if (error.code === 'ESRCH') abandon(previous.owner); }
      }
    });
    lastSweep = now();
  }
  function abandon(previousOwner) {
    db.prepare(`UPDATE events SET revision=2, meta=json_set(meta,'$.outcome','unknown','$.revision',2,
      '$.transportError','process_ended'),pending=?
      WHERE revision=1 AND owner=?`).run(remote ? 1 : 0, previousOwner);
  }
  function record(event) {
    if (closed || closing) throw new Error('Gravador encerrado.');
    sweep();
    const { request, response, ...metadata } = event;
    transaction(() => {
      const existing = revisionOf.get(event.id);
      if (existing && existing.revision >= event.revision) return;
      if (event.startedAt <= cutoff(metadataDays)) {
        if (event.revision === 1) throw new Error('Evento fora da retenção da auditoria.');
        return;
      }
      // Reserve a slot until the final revision is acknowledged, even if the initial revision already is.
      if (remote && !existing && reserved.get().n >= maxPending) {
        capacityExceeded = true;
        throw new Error('Fila de auditoria cheia.');
      }
      const expiredPayload = payloadDays === 0 || event.startedAt <= cutoff(payloadDays);
      insert.run(event.id, event.startedAt, event.revision, JSON.stringify(metadata),
        expiredPayload ? expired : JSON.stringify(request ?? null), expiredPayload ? expired : JSON.stringify(response ?? null),
        remote ? 1 : 0, owner, process.pid);
    });
  }
  async function drain() {
    for (;;) {
      sweep();
      const rows = batch.all(cutoff(metadataDays));
      if (!rows.length) return true;
      const payloadCutoff = cutoff(payloadDays);
      const events = rows.map(row => ({
        ...JSON.parse(row.meta),
        request: JSON.parse(row.started <= payloadCutoff ? expired : row.request),
        response: JSON.parse(row.started <= payloadCutoff ? expired : row.response),
      }));
      try { await remote.write(events); }
      catch {
        unavailable = true;
        nextDeliveryAt = now() + deliveryDelay;
        deliveryDelay = Math.min(60000, deliveryDelay * 2);
        return false;
      }
      if (closed) return false;
      transaction(() => {
        for (const row of rows) ack.run(row.id, row.revision);
        db.prepare('UPDATE health SET last_confirmed=? WHERE id=1').run(new Date(now()).toISOString());
      });
      if (reserved.get().n < maxPending) capacityExceeded = false;
      unavailable = false;
      nextDeliveryAt = 0;
      deliveryDelay = 5000;
    }
  }
  function flush(respectRetryTime = false) {
    if (!remote || closed) return Promise.resolve(true);
    if (respectRetryTime && now() < nextDeliveryAt) return Promise.resolve(false);
    if (!flushPromise) flushPromise = drain().finally(() => { flushPromise = undefined; });
    return flushPromise;
  }
  function health() {
    const p = pending.get();
    const gaps = db.prepare('SELECT * FROM ingest_gaps WHERE id=1').get();
    const atCapacity = capacityExceeded && reserved.get().n >= maxPending;
    const writeFailure = lastWriteFailureAt || gaps.last_write_failure_at;
    return { pending: p.n, oldestPendingAt: p.oldest, lastConfirmedAt: db.prepare('SELECT last_confirmed FROM health').get().last_confirmed,
      degraded: Boolean(unavailable || atCapacity || writeFailure || gaps.expired_pending), capacityExceeded: atCapacity,
      lastWriteFailureAt: writeFailure, expiredPending: gaps.expired_pending, lastExpiredAt: gaps.last_expired_at,
      storage: remote ? 'supabase' : 'local' };
  }
  function markWriteFailure() {
    lastWriteFailureAt = new Date(now()).toISOString();
    try { db.prepare('UPDATE ingest_gaps SET last_write_failure_at=? WHERE id=1').run(lastWriteFailureAt); }
    catch { /* Keep the signal in memory even when the local recorder itself is unavailable. */ }
  }
  const timer = setInterval(() => {
    try { sweep(); void flush(true).catch(() => { unavailable = true; }); } catch { unavailable = true; }
  }, 5000).unref();
  sweep(true);
  return { record, flush, health, sweep, markWriteFailure,
    async query(kind, params) {
      sweep();
      if (remote) {
        try {
          if (await flush(true)) {
            const result = await remote.query(kind, params);
            unavailable = false;
            return result;
          }
        } catch { unavailable = true; }
      }
      return queryJournal(db, kind, params, { metadataCutoff:cutoff(metadataDays), payloadCutoff:cutoff(payloadDays), expired });
    },
    close() {
      if (closePromise) return closePromise;
      closing = true;
      clearInterval(timer);
      closePromise = (async () => {
        try { abandon(owner); await flush(); } finally { closed = true; db.close(); }
      })();
      return closePromise;
    }
  };
}
