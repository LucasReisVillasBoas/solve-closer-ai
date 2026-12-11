import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const defaultDirectory = fileURLToPath(new URL('../.local/copilot/', import.meta.url));
function conflict() {
  return Object.assign(new Error('A operação já foi usada com outra avaliação.'), { status: 409, code: 'operation_conflict' });
}

export function openCopilotStore(directory = defaultDirectory) {
  if (directory !== ':memory:') mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(directory === ':memory:' ? directory : join(directory, 'recommendations.sqlite'));
  db.exec(`
    PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS attempts (
      id TEXT PRIMARY KEY, turn TEXT NOT NULL, generation TEXT NOT NULL, started INTEGER NOT NULL,
      finished INTEGER, state TEXT NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS one_active ON attempts(generation) WHERE state='pending';
    CREATE TABLE IF NOT EXISTS runs (
      seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE REFERENCES attempts(id), turn TEXT NOT NULL,
      generation TEXT NOT NULL UNIQUE, recommendation TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS by_turn ON runs(turn,seq DESC);
    CREATE TABLE IF NOT EXISTS feedback (
      seq INTEGER PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), actor TEXT NOT NULL,
      target TEXT NOT NULL, reaction TEXT NOT NULL, comment TEXT NOT NULL, operation TEXT NOT NULL,
      updated TEXT NOT NULL, UNIQUE(actor,run_id,operation));
    CREATE INDEX IF NOT EXISTS feedback_by_target ON feedback(run_id,actor,target,seq DESC);
  `);
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function recommendation(row) { return row ? JSON.parse(row.recommendation) : null; }
  const byGeneration = db.prepare('SELECT recommendation FROM runs WHERE generation=?');
  const byId = db.prepare('SELECT recommendation FROM runs WHERE turn=? AND id=?');
  const byTurn = db.prepare('SELECT recommendation FROM runs WHERE turn=? ORDER BY seq DESC');
  const closeAttempt = db.prepare("UPDATE attempts SET finished=?,state=? WHERE id=? AND state='pending'");
  const currentFeedback = db.prepare(`SELECT f.target,f.reaction,f.comment,f.operation AS operationId,f.updated AS updatedAt FROM feedback f
    WHERE f.run_id=? AND f.actor=? AND f.seq=(SELECT MAX(g.seq) FROM feedback g WHERE g.run_id=f.run_id AND g.actor=f.actor AND g.target=f.target)`);
  return {
    close() { db.close(); },
    forGeneration(generation) { return recommendation(byGeneration.get(generation)); },
    find(turn, id) { return recommendation(byId.get(turn, id)); },
    versions(turn, actor) {
      return byTurn.all(turn).map(row=>this.withFeedback(recommendation(row),actor));
    },
    begin(turn, generation) {
      return transaction(() => {
        const run = recommendation(byGeneration.get(generation));
        if (run) return { run };
        const time = Date.now();
        // Reclaim a dead worker after the model's timeout; its late completion cannot overwrite a replacement.
        db.prepare("UPDATE attempts SET state='expired',finished=? WHERE generation=? AND state='pending' AND started<?")
          .run(time, generation, time - 180000);
        if (db.prepare("SELECT 1 FROM attempts WHERE generation=? AND state='pending'").get(generation)) return { busy: true };
        const id = randomUUID();
        db.prepare("INSERT INTO attempts VALUES(?,?,?,?,NULL,'pending')").run(id, turn, generation, time);
        return { id };
      });
    },
    complete(id, turn, generation, run) {
      return transaction(() => {
        if (!closeAttempt.run(Date.now(), 'success', id).changes) {
          throw Object.assign(new Error('Outra tentativa assumiu a geração. Consulte a recomendação.'), { status: 409, code: 'changed' });
        }
        db.prepare('INSERT INTO runs(id,turn,generation,recommendation) VALUES(?,?,?,?)').run(id, turn, generation, JSON.stringify(run));
        return run;
      });
    },
    fail(id) { closeAttempt.run(Date.now(), 'failed', id); },
    withFeedback(run, actor) {
      const votes = currentFeedback.all(run.id, actor);
      return { ...run, feedback: Object.fromEntries(votes.map(v => [v.target, { ...v }])) };
    },
    vote(run, actor, input) {
      return transaction(() => {
        const existing = db.prepare('SELECT target,reaction,comment FROM feedback WHERE actor=? AND run_id=? AND operation=?')
          .get(actor, run.id, input.operationId);
        if (existing) {
          if (['target','reaction','comment'].some(k => existing[k] !== input[k])) throw conflict();
        } else {
          db.prepare('INSERT INTO feedback(run_id,actor,target,reaction,comment,operation,updated) VALUES(?,?,?,?,?,?,?)')
            .run(run.id, actor, input.target, input.reaction, input.comment, input.operationId, new Date().toISOString());
        }
        return this.withFeedback(run, actor);
      });
    },
  };
}
