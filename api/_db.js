// Database and push helpers for api/[fn].js (files starting with _ are not routes).
//
// The database is Neon Postgres, connected by Vercel's Neon integration (DATABASE_URL).
// It is reached over Neon's HTTP driver, so no connection is held open and the database
// can go to sleep between uses. Any other Postgres URL (local testing) goes through pg.
import { neon } from '@neondatabase/serverless';
import { setVapidDetails, sendNotification, generateVAPIDKeys } from 'web-push';
import { VERSION, STATEMENTS } from './_schema.js';

export const env = k => (process.env[k] || '').trim();
export const dbUrl = () => env('DATABASE_URL') || env('POSTGRES_URL');
export const KEY_RE = /^[A-Za-z0-9_-]{16,80}$/;
// Never let a connection string (it holds the password) reach the logs.
export const clean = s => String(s || '').replace(/postgres(ql)?:\/\/\S+/gi, 'postgres://…').slice(0, 300);

async function connect() {
  const url = dbUrl();
  if (!url) { const e = new Error('no_database'); e.code = 'NODB'; throw e; }
  let host = '';
  try { host = new URL(url).hostname; } catch { /* not a URL */ }
  if (/\.neon\.tech$/i.test(host)) {
    const sql = neon(url);
    return {
      query: (text, params = []) => sql.query(text, params),
      batch: list => sql.transaction(list.map(s => sql.query(s))),
    };
  }
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: url, max: 3, idleTimeoutMillis: 5000 });
  pool.on('error', () => {});
  return {
    query: async (text, params = []) => (await pool.query(text, params)).rows,
    async batch(list) {
      const c = await pool.connect();
      try {
        await c.query('begin');
        for (const s of list) await c.query(s);
        await c.query('commit');
      } catch (e) {
        await c.query('rollback').catch(() => {});
        throw e;
      } finally { c.release(); }
    },
  };
}
let dbP = null;
const db = () => (dbP ||= connect().catch(e => { dbP = null; throw e; }));

// The tables and functions are created on first use, and updated when db/schema.sql changes.
async function migrate() {
  const d = await db();
  let have = '';
  try { have = (await d.query('select public.tf_version() as v'))[0].v; } catch (e) { if (e.code !== '42883') throw e; }
  if (have !== VERSION) {
    await d.batch(['select pg_advisory_xact_lock(7461002)', ...STATEMENTS]);
    console.log('database schema is now', VERSION);
  }
  // A deploy can choose the family key, so the family link is known before anyone opens the app.
  // It is made once: if that feed log is deleted later, it stays deleted.
  const fk = env('FAMILY_KEY');
  if (KEY_RE.test(fk)) {
    await d.query(`with made as (insert into public.tf_settings (k, v) values ('family_key:' || md5($1::text), 'made') on conflict (k) do nothing returning 1)
      insert into public.families (key) select $1::text from made on conflict do nothing`, [fk]);
  }
}
let readyP = null;
export const ready = () => (readyP ||= migrate().catch(e => { readyP = null; throw e; }));

export async function q(text, params) {
  await ready();
  return (await db()).query(text, params);
}

// Push (VAPID) keys: from the environment if set, otherwise made once and kept in the database.
async function loadVapid() {
  let pub = env('VAPID_PUBLIC_KEY'), priv = env('VAPID_PRIVATE_KEY');
  if (!pub || !priv) {
    const read = () => q("select v from public.tf_settings where k = 'vapid'");
    let r = await read();
    if (!r.length) {
      const k = generateVAPIDKeys();
      await q("insert into public.tf_settings (k, v) values ('vapid', $1) on conflict (k) do nothing",
        [JSON.stringify({ pub: k.publicKey, priv: k.privateKey })]);
      r = await read();
    }
    ({ pub, priv } = JSON.parse(r[0].v));
  }
  return { pub, priv };
}
let vapidP = null;
export const vapid = () => (vapidP ||= loadVapid().catch(e => { vapidP = null; throw e; }));

let vapidSet = false;
export async function pushReady(req) {
  const v = await vapid();
  if (!vapidSet) {
    const host = env('VERCEL_PROJECT_PRODUCTION_URL') || (req && req.headers.host) || 'localhost';
    setVapidDetails(env('VAPID_SUBJECT') || `https://${host}`, v.pub, v.priv);
    vapidSet = true;
  }
}

// Send one notification. Subscriptions the push service has dropped are removed.
export async function sendTo(sub, payload, options = {}) {
  try {
    await sendNotification(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      JSON.stringify(payload),
      { TTL: 1800, urgency: 'high', timeout: 10000, ...options },
    );
    return 'sent';
  } catch (e) {
    const code = e && e.statusCode;
    if (code === 404 || code === 410) {
      await q('select public.tf_drop_sub($1::text)', [sub.endpoint]).catch(() => {});
      return 'gone';
    }
    console.error('push failed', code || '', clean((e && (e.body || e.message)) || e));
    return 'failed';
  }
}

export function body(req) {
  const b = req.body;
  if (b && typeof b === 'object' && !Buffer.isBuffer(b)) return b;
  try { return JSON.parse(String(b || '{}')); } catch { return {}; }
}
