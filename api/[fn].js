// Every /api/* route in one function, so one warm copy serves them all (fast first sync
// when a phone opens the app) and the reminders job hears about changes to the feed log.
//
//   POST /api/rpc         the phones' database calls (each needs the family key)
//   GET  /api/config      whether the database is connected, and the public push key
//   GET  /api/manifest    the install manifest, carrying the family link
//   GET  /api/reminders   run every minute by Vercel Cron (see vercel.json)
//   POST /api/snooze      "Snooze 15 min" on a reminder notification
//   POST /api/test-push   "Send a test" in Settings
import { timingSafeEqual } from 'node:crypto';
import { env, dbUrl, KEY_RE, clean, q, vapid, pushReady, sendTo, body } from './_db.js';
import { message } from './_message.js';

// A family key has a fixed shape. Anything else is turned away here, without waking the database.
const keyOk = k => typeof k === 'string' && KEY_RE.test(k);
const same = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

// The database functions a phone may call, with their arguments in order.
const FNS = {
  tf_status: [],
  tf_create_family: [],
  tf_sync: [['p_key', 'text'], ['p_since', 'timestamptz']],
  tf_put_feed: [['p_key', 'text'], ['p', 'jsonb']],
  tf_del_feed: [['p_key', 'text'], ['p_id', 'text']],
  tf_put_baby: [['p_key', 'text'], ['p', 'jsonb']],
  tf_put_sub: [['p_key', 'text'], ['p_endpoint', 'text'], ['p_p256dh', 'text'], ['p_auth', 'text']],
  tf_del_sub: [['p_key', 'text'], ['p_endpoint', 'text']],
};
const NO_RESULT = new Set(['tf_put_feed', 'tf_del_feed', 'tf_put_baby', 'tf_put_sub', 'tf_del_sub']);
const CHANGES_REMINDERS = new Set(['tf_put_feed', 'tf_del_feed', 'tf_put_baby']);

// When the reminders job next needs the database (ms). Kept in memory so the database
// can sleep between checks; 0 means look at the next run.
let nextCheck = 0;

function fail(res, e, where) {
  const code = (e && e.code) || '';
  if (code === 'P0001') return res.status(400).json({ message: e.message }); // bad_key, family_exists
  if (/^2[23]/.test(code)) return res.status(400).json({ message: 'invalid' }); // bad input or a rule broken
  if (code === 'NODB') return res.status(503).json({ message: 'no_database' });
  console.error(where, code, clean(e && e.message));
  return res.status(503).json({ message: 'unavailable' });
}

async function rpc(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ message: 'method' });
  const { fn, args } = body(req);
  const params = Object.hasOwn(FNS, fn) ? FNS[fn] : null;
  if (!params) return res.status(404).json({ message: 'unknown' });
  const a = args && typeof args === 'object' ? args : {};
  if (params[0] && params[0][0] === 'p_key' && !keyOk(a.p_key)) return res.status(400).json({ message: 'bad_key' });
  const vals = params.map(([name]) => (a[name] == null ? null : typeof a[name] === 'object' ? JSON.stringify(a[name]) : String(a[name])));
  const sql = `select public.${fn}(${params.map(([, type], i) => `$${i + 1}::${type}`).join(', ')}) as r`;
  res.setHeader('Cache-Control', 'no-store');
  try {
    const rows = await q(sql, vals);
    if (CHANGES_REMINDERS.has(fn)) nextCheck = 0;
    return res.status(200).json(NO_RESULT.has(fn) ? null : rows[0].r);
  } catch (e) { return fail(res, e, fn); }
}

async function config(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!dbUrl()) return res.status(200).json({ db: false, vapid: '' });
  try { return res.status(200).json({ db: true, vapid: (await vapid()).pub }); } catch (e) { return fail(res, e, 'config'); }
}

// The install manifest. It carries the family link so an app added to an iPhone or
// iPad Home Screen (which gets its own storage) opens straight into the feed log.
function manifest(req, res) {
  const join = String((req.query && req.query.join) || '');
  res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).send(JSON.stringify({
    id: '/',
    name: 'Twin feeds',
    short_name: 'Twin feeds',
    description: 'Feeding tracker for newborn twins',
    start_url: KEY_RE.test(join) ? `/?join=${join}` : '/',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#121110',
    theme_color: '#121110',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }));
}

// Run every minute. Sends one notification per family to every phone with reminders on.
// Between reminders it answers from memory and leaves the database asleep.
async function reminders(req, res) {
  // Vercel Cron sends the secret as a Bearer token. It is never taken from the address, which can end up in logs.
  const secret = env('CRON_SECRET');
  if (secret && !same(req.headers.authorization || '', `Bearer ${secret}`)) return res.status(401).json({ error: 'unauthorized' });
  if (!dbUrl()) return res.status(200).json({ skipped: 'no database' });
  const now = Date.now();
  const force = !!secret && req.query && 'force' in req.query;
  if (now < nextCheck && !force) return res.status(200).json({ waiting: Math.round((nextCheck - now) / 1000) });
  try {
    await pushReady(req);
    const due = await q('select * from public.tf_claim_reminders()');
    const families = new Map();
    for (const r of due) {
      if (!families.has(r.family_id)) families.set(r.family_id, []);
      families.get(r.family_id).push(r);
    }
    let sent = 0;
    for (const [family, rows] of families) {
      const subs = await q('select * from public.tf_family_subs($1::uuid)', [family]);
      const payload = message(rows, Date.now());
      // One topic for reminders: a phone that was offline gets only the newest one, not a backlog.
      const results = await Promise.all(subs.map(s => sendTo(s, payload, { topic: 'feed-reminder' })));
      sent += results.filter(x => x === 'sent').length;
    }
    const info = (await q('select public.tf_next_check() as r'))[0].r || {};
    const next = info.next == null ? Infinity : Number(info.next);
    nextCheck = info.hot ? now + 50e3 : Math.min(next, now + 30 * 60e3);
    return res.status(200).json({ due: due.length, sent, next: new Date(nextCheck).toISOString() });
  } catch (e) {
    nextCheck = 0;
    return fail(res, e, 'reminders');
  }
}

async function snooze(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  const { key, babies } = body(req);
  if (!Array.isArray(babies)) return res.status(400).json({ error: 'bad_request' });
  if (!keyOk(key)) return res.status(403).json({ error: 'bad_key' });
  const until = Date.now() + 15 * 60000;
  try {
    for (const id of new Set(babies.filter(b => b === 'a' || b === 'b'))) {
      await q('select public.tf_put_baby($1::text, $2::jsonb)', [key, JSON.stringify({ id, snooze: until })]);
    }
  } catch (e) {
    if (e && e.code === 'P0001') return res.status(403).json({ error: e.message });
    console.error('snooze', clean(e && e.message));
    return res.status(502).json({ error: 'unavailable' });
  }
  nextCheck = 0;
  return res.status(200).json({ until });
}

async function testPush(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  const { key, endpoint } = body(req);
  if (typeof key !== 'string' || typeof endpoint !== 'string') return res.status(400).json({ error: 'bad_request' });
  if (!keyOk(key)) return res.status(404).json({ error: 'not_found' });
  try {
    await pushReady(req);
    const subs = await q('select * from public.tf_sub_by_key($1::text, $2::text)', [key, endpoint]);
    if (!subs.length) return res.status(404).json({ error: 'not_found' });
    const result = await sendTo(subs[0], {
      title: 'Reminders are on',
      body: 'Feed reminders will look like this on this phone.',
      tag: 'feed-test', url: '/',
    }, { TTL: 120 });
    return res.status(result === 'sent' ? 200 : 502).json({ result });
  } catch (e) { return fail(res, e, 'test-push'); }
}

const ROUTES = { rpc, config, manifest, reminders, snooze, 'test-push': testPush };

export default async function handler(req, res) {
  const name = String((req.query && req.query.fn) || new URL(req.url, 'http://x').pathname.split('/').pop() || '');
  const route = Object.hasOwn(ROUTES, name) ? ROUTES[name] : null;
  if (!route) return res.status(404).json({ error: 'not_found' });
  return route(req, res);
}
