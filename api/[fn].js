// Every /api/* route in one function, so one warm copy serves them all (fast first sync
// when a phone opens the app) and the reminders job hears about changes to the feed log.
//
//   POST /api/rpc         the phones' database calls (each needs the family key, except
//                         starting a new feed log, which is limited per address)
//   POST /api/passkey     saving a passkey for a feed log, and signing in with one
//   GET  /api/config      whether the database is connected, and the public push key
//   GET  /api/manifest    the install manifest, carrying the family link
//   GET  /api/reminders   run every minute by Vercel Cron (see vercel.json)
//   POST /api/snooze      "Snooze 15 min" on a reminder notification
//   POST /api/test-push   "Send a test" in Settings
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { env, dbUrl, KEY_RE, clean, q, vapid, pushReady, sendTo, body } from './_db.js';
import { message } from './_message.js';

// A family key has a fixed shape. Anything else is turned away here, without waking the database.
const keyOk = k => typeof k === 'string' && KEY_RE.test(k);
const same = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

// The visitor's address, as Vercel passes it on. Only used, as a salted hash, to limit
// how many feed logs can be started from one place.
const clientIp = req => String(req.headers['x-real-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0]
  || (req.socket && req.socket.remoteAddress) || '').trim().slice(0, 100);

// The database functions a phone may call, with their arguments in order.
const FNS = {
  tf_status: [],
  tf_create_family: [['p_ip', 'text']], // the server fills in p_ip
  tf_delete_family: [['p_key', 'text']],
  tf_sync: [['p_key', 'text'], ['p_since', 'timestamptz']],
  tf_put_feed: [['p_key', 'text'], ['p', 'jsonb']],
  tf_del_feed: [['p_key', 'text'], ['p_id', 'text']],
  tf_put_weight: [['p_key', 'text'], ['p', 'jsonb']],
  tf_del_weight: [['p_key', 'text'], ['p_id', 'text']],
  tf_put_baby: [['p_key', 'text'], ['p', 'jsonb']],
  tf_put_sub: [['p_key', 'text'], ['p_endpoint', 'text'], ['p_p256dh', 'text'], ['p_auth', 'text']],
  tf_del_sub: [['p_key', 'text'], ['p_endpoint', 'text']],
};
const NO_RESULT = new Set(['tf_put_feed', 'tf_del_feed', 'tf_put_weight', 'tf_del_weight', 'tf_put_baby', 'tf_put_sub', 'tf_del_sub', 'tf_delete_family']);
const CHANGES_REMINDERS = new Set(['tf_put_feed', 'tf_del_feed', 'tf_put_baby']);

// When the reminders job next needs the database (ms). Kept in memory so the database
// can sleep between checks; 0 means look at the next run.
let nextCheck = 0;

function fail(res, e, where) {
  const code = (e && e.code) || '';
  if (code === 'P0001') return res.status(400).json({ message: e.message }); // bad_key, too_many, expired, ...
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
  const a = { ...(args && typeof args === 'object' ? args : {}) };
  if (fn === 'tf_create_family') a.p_ip = clientIp(req);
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

// ---------- passkeys ----------
// A passkey signs in to one family's feed log, with Face ID, a fingerprint or the screen
// lock, and syncs through the phone's password manager (iCloud Keychain, Google Password
// Manager). Saving one needs the family key; signing in with one gives the key back.
// Steps: add-options, add (saving one), signin-options, signin.
const ALGS = [-8, -7, -257]; // Ed25519, P-256 and RSA: what phones and password managers use
const B64U_RE = /^[A-Za-z0-9_-]+$/;
// A passkey belongs to the address the app is opened at, such as mumos.vercel.app.
function site(req) {
  const host = String(req.headers.host || '').trim().toLowerCase();
  const rpID = host.replace(/:\d+$/, '');
  return { rpID, origin: `${rpID === 'localhost' ? 'http' : 'https'}://${host}` };
}
// The challenge a phone's reply answers, read from the reply itself.
function answered(r) {
  try {
    const c = JSON.parse(Buffer.from(String(r.response.clientDataJSON), 'base64url').toString('utf8')).challenge;
    return typeof c === 'string' && c.length >= 16 && c.length <= 200 && B64U_RE.test(c) ? c : '';
  } catch { return ''; }
}
const bytes = n => new Uint8Array(randomBytes(n)); // a standalone copy, not a view of a shared buffer
// Loaded only when a passkey is used, so it doesn't slow down the start of every other call.
let webauthnP = null;
const webauthn = () => (webauthnP ||= import('@simplewebauthn/server').catch(e => { webauthnP = null; throw e; }));

async function passkey(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ message: 'method' });
  res.setHeader('Cache-Control', 'no-store');
  const b = body(req), r = b.response, { rpID, origin } = site(req);
  const bad = message => res.status(400).json({ message });
  try {
    const {
      generateRegistrationOptions, verifyRegistrationResponse,
      generateAuthenticationOptions, verifyAuthenticationResponse,
    } = await webauthn();
    if (b.step === 'add-options' || b.step === 'signin-options') {
      if (b.step === 'add-options' && !keyOk(b.key)) return bad('bad_key');
      const challenge = bytes(32), text = Buffer.from(challenge).toString('base64url');
      const f = (await q('select public.tf_pk_begin($1::text, $2::text) as r', [text, b.step === 'add-options' ? b.key : null]))[0].r;
      const options = b.step === 'signin-options'
        ? await generateAuthenticationOptions({ rpID, challenge, userVerification: 'preferred' })
        : await generateRegistrationOptions({
          rpName: 'Twin feeds', rpID, userName: f.name, userDisplayName: f.name,
          userID: new Uint8Array(Buffer.from(f.user, 'hex')), challenge,
          excludeCredentials: f.exclude.map(id => ({ id })),
          authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
          supportedAlgorithmIDs: ALGS, preferredAuthenticatorType: 'localDevice',
        });
      if (options.challenge !== text) throw new Error('challenge encoding changed');
      return res.status(200).json(options);
    }
    if (b.step !== 'add' && b.step !== 'signin') return bad('invalid');
    if (!r || typeof r !== 'object' || typeof r.id !== 'string' || r.id.length < 16 || r.id.length > 1400 || !B64U_RE.test(r.id)) return bad('invalid');
    const challenge = answered(r);
    if (!challenge) return bad('invalid');

    if (b.step === 'add') {
      if (!keyOk(b.key)) return bad('bad_key');
      const family = (await q('select public.tf_pk_take($1::text, $2::text) as r', [challenge, b.key]))[0].r;
      let v;
      try {
        v = await verifyRegistrationResponse({
          response: r, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID,
          requireUserVerification: false, supportedAlgorithmIDs: ALGS,
        });
      } catch (e) { console.error('passkey add', clean(e && e.message)); return bad('not_verified'); }
      if (!v.verified) return bad('not_verified');
      const c = v.registrationInfo.credential;
      await q('select public.tf_pk_save($1::uuid, $2::text, $3::text, $4::bigint, $5::text)',
        [family, c.id, Buffer.from(c.publicKey).toString('base64url'), c.counter || 0, (c.transports || []).join(',').slice(0, 200)]);
      return res.status(200).json({ ok: true });
    }

    const found = (await q('select public.tf_pk_signin($1::text, $2::text) as r', [challenge, r.id]))[0].r;
    if (!found) return bad('unknown_passkey'); // its feed log was deleted
    let v;
    try {
      v = await verifyAuthenticationResponse({
        response: r, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: false,
        credential: {
          id: r.id, publicKey: new Uint8Array(Buffer.from(found.public_key, 'base64url')),
          counter: Number(found.counter) || 0, transports: found.transports ? found.transports.split(',') : undefined,
        },
      });
    } catch (e) { console.error('passkey signin', clean(e && e.message)); return bad('not_verified'); }
    if (!v.verified) return bad('not_verified');
    await q('select public.tf_pk_used($1::text, $2::bigint)', [r.id, v.authenticationInfo.newCounter || 0]);
    return res.status(200).json({ key: found.key });
  } catch (e) { return fail(res, e, 'passkey'); }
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

const ROUTES = { rpc, passkey, config, manifest, reminders, snooze, 'test-push': testPush };

export default async function handler(req, res) {
  const name = String((req.query && req.query.fn) || new URL(req.url, 'http://x').pathname.split('/').pop() || '');
  const route = Object.hasOwn(ROUTES, name) ? ROUTES[name] : null;
  if (!route) return res.status(404).json({ error: 'not_found' });
  return route(req, res);
}
