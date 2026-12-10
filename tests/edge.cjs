const { chromium } = require('playwright');
let fails = 0;
const ok = (b, m) => { console.log((b ? 'PASS ' : 'FAIL ') + m); if (!b) fails++; };
const sql = (port, q) => fetch(`http://127.0.0.1:${port}/__sql`, { method: 'POST', body: q }).then(r => r.json());
(async () => {
  const b = await chromium.launch();
  const errs = [];
  const mk = async () => { const ctx = await b.newContext({ viewport: { width: 412, height: 800 } }); const p = await ctx.newPage(); p.on('pageerror', e => errs.push(String(e))); return { ctx, p }; };
  const KEY = 'fk0123456789abcdef0123456789abcdef012345';

  // a family made at deploy time: the link opens straight into naming the twins
  let { ctx, p } = await mk();
  await p.goto('http://127.0.0.1:8797/?join=' + KEY);
  await p.waitForSelector('#su-a', { timeout: 10000 });
  ok(true, 'family link from the deploy opens "Name the twins"');
  await p.fill('#su-a', 'Leo'); await p.fill('#su-b', 'Max');
  await p.click('[data-a="setup"]');
  await p.waitForSelector('.card [data-a="start"]', { timeout: 10000 });
  // the home screen shows at once and the names sync just after, so give it a moment
  let n = 0;
  for (let i = 0; i < 50 && n !== 2; i++) { n = (await sql(8797, 'select count(*)::int n from babies'))[0].n; if (n !== 2) await p.waitForTimeout(100); }
  ok(n === 2, 'twins saved (' + n + ')');
  await ctx.close();
  ({ ctx, p } = await mk());
  await p.goto('http://127.0.0.1:8797/');
  await p.waitForSelector('#joinIn', { timeout: 10000 });
  ok(await p.isVisible('[data-a="create"]'), 'without the link: a visitor can start their own feed log, or paste a link');
  const create = await fetch('http://127.0.0.1:8797/api/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fn: 'tf_create_family', args: {} }) });
  const k2 = create.status === 200 ? await create.json() : '';
  ok(/^[a-f0-9]{40}$/.test(k2) && k2 !== KEY, 'anyone can start another feed log next to the deploy-time one');
  const marker = await sql(8797, "select count(*)::int n from tf_settings where k like 'family_key:%'");
  ok(marker[0].n === 1, 'the deploy-time family is made once, so deleting it sticks');
  const old = await fetch('http://127.0.0.1:8797/api/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fn: 'tf_status', args: {} }) });
  ok(old.status === 200 && (await old.json()).family === false, 'pages from before still offer to start a log');
  const unknown = await fetch('http://127.0.0.1:8797/api/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fn: 'tf_claim_reminders', args: {} }) });
  ok(unknown.status === 404, 'server-only functions cannot be called by phones: ' + unknown.status);
  const bad = await fetch('http://127.0.0.1:8797/api/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fn: 'tf_put_feed', args: { p_key: KEY, p: { id: 'bad id!', baby: 'a', start: 1, kind: 'breast' } } }) });
  ok(bad.status === 400 && (await bad.json()).message === 'invalid', 'bad input refused cleanly');
  await ctx.close();

  // no database connected yet
  ({ ctx, p } = await mk());
  await p.goto('http://127.0.0.1:8795/');
  await p.waitForTimeout(1500);
  const t = (await p.textContent('#view')).trim();
  ok(/Almost ready/.test(t) && /Neon/.test(t), 'no database: ' + t.slice(0, 90));
  await ctx.close();

  // server unreachable on first open, then back
  ({ ctx, p } = await mk());
  await p.route('**/api/config', r => r.abort());
  await p.goto('http://127.0.0.1:8790/');
  await p.waitForTimeout(1500);
  ok(/Can’t reach/.test(await p.textContent('#view')), 'offline first open explained');
  await p.unroute('**/api/config');
  await p.click('[data-a="retry"]');
  await p.waitForTimeout(1500);
  ok(/family link|Join|link/i.test(await p.textContent('#view')), 'after Try again it asks for the family link: ' + (await p.textContent('#view')).trim().slice(0, 60));
  await ctx.close();

  // the manifest and config
  const m = await (await fetch('http://127.0.0.1:8797/api/manifest?join=' + KEY)).json();
  ok(m.start_url === '/?join=' + KEY && m.icons.length === 3, 'manifest carries the family link');
  const nc = await (await fetch('http://127.0.0.1:8795/api/config')).json();
  ok(nc.db === false, 'config says no database');
  const nf = await fetch('http://127.0.0.1:8797/api/nope');
  ok(nf.status === 404, 'unknown api route is 404');

  // security headers, as vercel.json sets them
  const home = await fetch('http://127.0.0.1:8797/');
  const csp = home.headers.get('content-security-policy') || '';
  ok(/script-src 'self' 'sha256-/.test(csp) && /frame-ancestors 'none'/.test(csp), 'page has a Content Security Policy with script hashes');
  ok(home.headers.get('x-frame-options') === 'DENY' && home.headers.get('referrer-policy') === 'no-referrer', 'page cannot be framed and sends no referrer');
  // malformed keys are turned away before the database
  const rpc = (fn, args) => fetch('http://127.0.0.1:8797/api/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fn, args }) });
  const malformed = await rpc('tf_sync', { p_key: 'short', p_since: null });
  ok(malformed.status === 400 && (await malformed.json()).message === 'bad_key', 'malformed family key gets bad_key');
  const wk = await rpc('tf_sync', { p_key: 'x'.repeat(40), p_since: null });
  ok(wk.status === 400 && (await wk.json()).message === 'bad_key', 'wrong family key gets bad_key');
  const sz = await fetch('http://127.0.0.1:8797/api/snooze', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: '<script>', babies: ['a'] }) });
  ok(sz.status === 403, 'snooze with a malformed key is refused: ' + sz.status);
  // the reminders job takes its secret only as a Bearer token, never from the address
  const viaQuery = await fetch('http://127.0.0.1:8797/api/reminders?secret=cron-test');
  ok(viaQuery.status === 401, 'reminders refuse the secret in the address: ' + viaQuery.status);
  const viaHeader = await fetch('http://127.0.0.1:8797/api/reminders', { headers: { authorization: 'Bearer cron-test' } });
  ok(viaHeader.status === 200, 'reminders accept the Bearer secret: ' + viaHeader.status);
  const wrong = await fetch('http://127.0.0.1:8797/api/reminders', { headers: { authorization: 'Bearer cron-tesX' } });
  ok(wrong.status === 401, 'reminders refuse a wrong secret');

  ok(errs.length === 0, 'no page errors ' + errs.join(' | '));
  await b.close();
  console.log(fails ? fails + ' FAILED' : 'ALL PASSED');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log('CRASH ' + (e && e.stack || e)); process.exit(2); });
