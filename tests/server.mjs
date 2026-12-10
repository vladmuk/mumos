// Local stand-in for Vercel: static files from public/, /api/* through api/[fn].js,
// a real local Postgres, and a fake HTTPS push service that decrypts what it receives.
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import pg from 'pg';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(HERE, '..');
const PG = (process.env.TEST_PG || 'postgres://postgres@127.0.0.1:54329').replace(/\/$/, '');
const CERTS = process.env.CERT_DIR || HERE;
const PORT = +(process.env.PORT || 8790), PUSH_PORT = PORT + 1;
const require = createRequire(ROOT + '/node_modules/web-push/package.json');
const ece = require('http_ece');
const DB = process.env.DB || 'tf4';

Object.assign(process.env, { DATABASE_URL: `${PG}/${DB}`, CRON_SECRET: 'cron-test' });
if (process.env.NO_CONFIG) delete process.env.DATABASE_URL;
if (process.env.NEON_SHIM) {
  // go through the real Neon HTTP driver, pointed at the local stand-in
  const { neonConfig } = await import(ROOT + '/node_modules/@neondatabase/serverless/index.mjs');
  neonConfig.fetchEndpoint = () => 'http://127.0.0.1:4444/sql';
  process.env.DATABASE_URL = `postgresql://postgres:x@ep-local-123456-pooler.eu-west-2.aws.neon.tech/${DB}?sslmode=require&channel_binding=require`;
}

const app = (await import(ROOT + '/api/[fn].js')).default;
const pool = new pg.Pool({ connectionString: `${PG}/${DB}` });

// The response headers vercel.json gives each path (Content Security Policy and friends),
// so the browser tests run under the same rules as the live app.
const HEADERS = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8')).headers.map(h => ({
  re: new RegExp('^' + h.source.split('(.*)').map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(.*)') + '$'),
  headers: h.headers,
}));
const stats = { rpc: {}, api: {} };

const readBody = req => new Promise(r => { const b = []; req.on('data', d => b.push(d)); req.on('end', () => r(Buffer.concat(b))); });
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.txt': 'text/plain' };

// fake push service
const pushed = [];
const subs = {};
const pushServer = https.createServer({ key: fs.readFileSync(CERTS + '/key.pem'), cert: fs.readFileSync(CERTS + '/cert.pem') }, async (req, res) => {
  const body = await readBody(req);
  const id = req.url.split('/').pop();
  let payload = null, err = null;
  try {
    const s = subs[id];
    payload = JSON.parse(ece.decrypt(body, { version: 'aes128gcm', privateKey: s.ecdh, authSecret: s.auth }).toString('utf8'));
  } catch (e) { err = String(e.message || e); }
  pushed.push({ path: req.url, ttl: req.headers.ttl, urgency: req.headers.urgency, topic: req.headers.topic, auth: (req.headers.authorization || '').slice(0, 6), payload, err });
  if (req.url.startsWith('/gone/')) { res.writeHead(410); return res.end(); }
  res.writeHead(201); res.end();
});
pushServer.listen(PUSH_PORT, '127.0.0.1');

const json = (res, o, st = 200) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://127.0.0.1:${PORT}`);
  for (const h of HEADERS) if (h.re.test(u.pathname)) for (const { key, value } of h.headers) res.setHeader(key, value);
  try {
    if (u.pathname === '/__sql') {
      const r = await pool.query((await readBody(req)).toString());
      return json(res, Array.isArray(r) ? r.map(x => x.rows) : r.rows);
    }
    if (u.pathname === '/__pushed') return json(res, pushed);
    if (u.pathname === '/__stats') return json(res, stats);
    if (u.pathname === '/__down') { global.DOWN = u.searchParams.get('v') === '1'; return json(res, global.DOWN); }
    if (u.pathname === '/__newsub') {
      const id = crypto.randomBytes(6).toString('hex'), ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
      const auth = crypto.randomBytes(16);
      subs[id] = { ecdh, auth };
      const pre = u.searchParams.get('gone') ? 'gone' : 'push';
      const sub = { endpoint: `https://127.0.0.1:${PUSH_PORT}/${pre}/${id}`, p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') };
      let st = 200;
      try { await pool.query('select public.tf_put_sub($1, $2, $3, $4)', [u.searchParams.get('key'), sub.endpoint, sub.p256dh, sub.auth]); } catch (e) { st = 400; }
      return json(res, { st, sub });
    }
    if (u.pathname.startsWith('/api/')) {
      const name = u.pathname.slice(5);
      stats.api[name] = (stats.api[name] || 0) + 1;
      const raw = (await readBody(req)).toString();
      if (name === 'rpc') {
        try { const fn = JSON.parse(raw).fn; stats.rpc[fn] = (stats.rpc[fn] || 0) + 1; } catch {}
        if (global.DOWN) { res.writeHead(503, { 'content-type': 'text/plain' }); return res.end('down'); }
      }
      // what Vercel gives a function: query (with the [fn] path segment), parsed body, res helpers
      req.query = { ...Object.fromEntries(u.searchParams), fn: name };
      req.body = (req.headers['content-type'] || '').includes('json') && raw ? JSON.parse(raw) : raw;
      res.status = c => { res.statusCode = c; return res; };
      res.json = o => { if (!res.getHeader('content-type')) res.setHeader('content-type', 'application/json; charset=utf-8'); res.end(JSON.stringify(o)); return res; };
      res.send = b => { res.end(typeof b === 'string' || Buffer.isBuffer(b) ? b : JSON.stringify(b)); return res; };
      return await app(req, res);
    }
    let p = decodeURIComponent(u.pathname);
    if (p === '/') p = '/index.html';
    const file = path.join(ROOT, 'public', path.normalize(p));
    if (!file.startsWith(ROOT + '/public/') || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    console.error('server error', u.pathname, e);
    if (!res.headersSent) res.writeHead(500);
    res.end('error');
  }
});
server.listen(PORT, '127.0.0.1', () => console.log('test server on', PORT, 'push on', PUSH_PORT, 'db', DB, process.env.NO_CONFIG ? '(no database)' : ''));
