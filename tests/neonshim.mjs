// A small stand-in for Neon's HTTP SQL endpoint (POST /sql), backed by local Postgres,
// speaking the same request and response format the @neondatabase/serverless driver uses.
import http from 'node:http';
import pg from 'pg';
const PG = (process.env.TEST_PG || 'postgres://postgres@127.0.0.1:54329').replace(/\/$/, '');
const pools = {};
const raw = { getTypeParser: () => v => v };   // Neon-Raw-Text-Output: values as text
const ERR = ['severity', 'code', 'detail', 'hint', 'position', 'internalPosition', 'internalQuery', 'where', 'schema', 'table', 'column', 'dataType', 'constraint', 'file', 'line', 'routine'];
const stats = { single: 0, batch: 0, errors: 0, headers: {} };
const out = r => ({ fields: r.fields.map(f => ({ name: f.name, dataTypeID: f.dataTypeID })), rows: r.rows, command: r.command, rowCount: r.rowCount, rowAsArray: true });
http.createServer(async (req, res) => {
  if (req.url === '/__stats') { res.end(JSON.stringify(stats)); return; }
  const chunks = []; for await (const c of req) chunks.push(c);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  const cs = req.headers['neon-connection-string'];
  stats.headers = { raw: req.headers['neon-raw-text-output'], array: req.headers['neon-array-mode'], cs: !!cs };
  const db = new URL(cs).pathname.slice(1);
  const pool = pools[db] ||= new pg.Pool({ connectionString: `${PG}/${db}`, max: 4 });
  const c = await pool.connect();
  const run = q => c.query({ text: q.query, values: q.params, rowMode: 'array', types: raw });
  try {
    let result;
    if (Array.isArray(body.queries)) {
      stats.batch++;
      await c.query('begin');
      const results = [];
      for (const q of body.queries) results.push(out(await run(q)));
      await c.query('commit');
      result = { results };
    } else { stats.single++; result = out(await run(body)); }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(result));
  } catch (e) {
    stats.errors++;
    if (Array.isArray(body.queries)) await c.query('rollback').catch(() => {});
    const o = { message: e.message }; for (const k of ERR) if (e[k] !== undefined) o[k] = e[k];
    res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify(o));
  } finally { c.release(); }
}).listen(4444, '127.0.0.1', () => console.log('neon http stand-in on 4444'));
