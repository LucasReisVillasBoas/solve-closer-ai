const filterFields = { environment: 'environment', provider: 'provider', operation: 'operation',
  route: 'route', direction: 'direction', result: 'outcome' };
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const invalid = () => Object.assign(new Error('Filtro de governança inválido.'), { status: 400 });

function iso(value) {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw invalid();
  return new Date(ms).toISOString();
}

export function requestParams(url, id, now = new Date()) {
  if (id && !uuid.test(id)) throw invalid();
  const search = url.searchParams;
  const cutoff = iso(search.get('cutoff') || now.toISOString());
  const to = iso(search.get('to') || cutoff);
  const from = iso(search.get('from') || new Date(Date.parse(to) - 86400000).toISOString());
  const limit = Number(search.get('limit') || 50);
  if (from > to || !Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid();
  const p = { id, cutoff, to, from, limit };
  for (const field of Object.keys(filterFields)) {
    const value = search.get(field);
    if (value && (value.length > 180 || /[\r\n\0]/.test(value))) throw invalid();
    if (value) p[field] = value;
  }
  const connection = search.get('connectionId');
  if (connection && connection !== 'unconfigured' && !uuid.test(connection)) throw invalid();
  if (connection) p.connectionId = connection;
  const cursor = search.get('cursor');
  if (cursor) {
    if (cursor.length > 200) throw invalid();
    try {
      const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString());
      if (!Array.isArray(decoded) || ![2,3].includes(decoded.length) || typeof decoded[0] !== 'string'
        || !Number.isFinite(Date.parse(decoded[0])) || !uuid.test(decoded[1])
        || (decoded.length === 3 && !/^[A-Za-z0-9_-]{1,48}$/.test(decoded[2]))) throw invalid();
    } catch { throw invalid(); }
    p.cursor = cursor;
  }
  return p;
}

export function queryJournal(db, kind, p, { metadataCutoff, payloadCutoff, expired }) {
  if (kind === 'detail') {
    const row = db.prepare(`SELECT meta,
      CASE WHEN started<=? THEN ? ELSE request END AS request,
      CASE WHEN started<=? THEN ? ELSE response END AS response
      FROM events WHERE id=? AND started>? AND (? IS NULL OR json_extract(meta,'$.environment')=?)`)
      .get(payloadCutoff, expired, payloadCutoff, expired, p.id, metadataCutoff, p.environment ?? null, p.environment ?? null);
    return row ? { event: JSON.parse(row.meta), request: JSON.parse(row.request), response: JSON.parse(row.response) } : null;
  }
  if (kind === 'trace') {
    // A late participant sees the whole shared operation, including HTTP attempts already completed.
    // Resolve only that group's children and their initiating entry. Sibling auth and storage reads stay private.
    const rows = db.prepare(`WITH visible AS NOT MATERIALIZED (
        SELECT id,started,meta FROM events WHERE started>? AND (? IS NULL OR json_extract(meta,'$.environment')=?)
      ), direct AS (
        SELECT * FROM visible WHERE json_extract(meta,'$.traceId')=?
          OR EXISTS(SELECT 1 FROM json_each(meta,'$.relatedTraceIds') WHERE value=?)
      ), memberships(grp) AS (
        SELECT j.value FROM direct d, json_each(d.meta,'$.sharedWorkIds') j
          WHERE json_extract(d.meta,'$.traceId')=? AND json_extract(d.meta,'$.direction')='in'
        UNION SELECT json_extract(meta,'$.sharedWorkId') FROM direct WHERE json_extract(meta,'$.sharedWorkId') IS NOT NULL
      ), shared AS (
        SELECT * FROM visible WHERE json_extract(meta,'$.direction')='out'
          AND json_extract(meta,'$.sharedWorkId') IN (SELECT grp FROM memberships)
      )
      SELECT meta FROM visible WHERE id IN (SELECT id FROM direct UNION SELECT id FROM shared)
        OR (json_extract(meta,'$.direction')='in' AND id IN (SELECT json_extract(meta,'$.parentId') FROM shared))
      ORDER BY started,id`).all(metadataCutoff, p.environment ?? null, p.environment ?? null, p.id, p.id, p.id);
    return { events: rows.map(row => JSON.parse(row.meta)) };
  }
  const terms = ['started>?', 'started>=?', 'started<=?', 'started<=?'];
  const values = [metadataCutoff, p.from, p.to, p.cutoff];
  if (p.connectionId === 'unconfigured') terms.push("json_extract(meta,'$.connectionId') IS NULL");
  else if (p.connectionId) {
    terms.push("json_extract(meta,'$.connectionId')=?");
    values.push(p.connectionId);
  }
  for (const [field, column] of Object.entries(filterFields)) {
    if (!p[field]) continue;
    if (field === 'result' && ['429','rateLimited'].includes(p[field])) {
      terms.push("json_extract(meta,'$.status')=429");
      continue;
    }
    terms.push("json_extract(meta,'$." + column + "')=?");
    values.push(p[field]);
  }
  if (kind === 'list') {
    if (p.cursor) {
      terms.push('(started,id)<(?,?)');
      const [started, id] = JSON.parse(Buffer.from(p.cursor,'base64url').toString());
      values.push(iso(started), id);
    }
    const sql = 'SELECT id,started,meta FROM events WHERE ' + terms.join(' AND ') + ' ORDER BY started DESC,id DESC LIMIT ?';
    const rows = db.prepare(sql).all(...values, p.limit + 1);
    const more = rows.length > p.limit;
    if (more) rows.pop();
    const last = rows.at(-1);
    return { events: rows.map(row => JSON.parse(row.meta)), cutoff: p.cutoff,
      nextCursor: more ? Buffer.from(JSON.stringify([last.started,last.id])).toString('base64url') : null };
  }
  const where = ' FROM events WHERE ' + terms.join(' AND ');
  const totals = db.prepare(`SELECT count(*) FILTER (WHERE json_extract(meta,'$.direction')='in') AS incoming,
    count(*) FILTER (WHERE json_extract(meta,'$.direction')='out') AS outgoing,
    count(*) FILTER (WHERE json_extract(meta,'$.outcome')='error') AS failures,
    count(*) FILTER (WHERE json_extract(meta,'$.outcome')='unknown') AS unknown,
    count(*) FILTER (WHERE json_extract(meta,'$.status')=429) AS rateLimited` + where).get(...values);
  const duration = "json_extract(meta,'$.durationMs')";
  const ordered = 'SELECT ' + duration + ' AS ms' + where + ' AND ' + duration + ' IS NOT NULL';
  const percentile = db.prepare('WITH timings AS (' + ordered + '), ranked AS (SELECT ms,cume_dist() OVER(ORDER BY ms) AS rank FROM timings) SELECT min(ms) AS p95 FROM ranked WHERE rank>=0.95').get(...values);
  const top = field => db.prepare("SELECT json_extract(meta,'$." + field + "') AS name, count(*) AS count" + where
    + ' GROUP BY name ORDER BY count DESC,name LIMIT 20').all(...values);
  return { ...totals, p95: percentile.p95, byEndpoint: top('route'), byOperation: top('operation') };
}
