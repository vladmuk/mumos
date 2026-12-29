// Two phones (A: Pixel-sized, B: iPad-sized) against the local server.
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://127.0.0.1:8790';
const OUT = __dirname + '/shots';
require('fs').mkdirSync(OUT, { recursive: true });
const sql = q => fetch(BASE + '/__sql', { method: 'POST', body: q }).then(r => r.json());
const j = (u, o) => fetch(BASE + u, o).then(async r => ({ status: r.status, body: await r.text() }));
let failures = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) failures++; };
const until = async (fn, ms = 20000, step = 250) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await fn()) return true; } catch (e) {} await new Promise(r => setTimeout(r, step)); } return false; };

(async () => {
  const browser = await chromium.launch();
  const mk = async (viewport, name) => {
    const ctx = await browser.newContext({ viewport, locale: 'en-GB', timezoneId: 'Europe/London', deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(name + ' pageerror: ' + e));
    page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errs.push(name + ' ' + m.type() + ': ' + m.text()); });
    return { ctx, page, errs };
  };
  const A = await mk({ width: 412, height: 915 }, 'A'), B = await mk({ width: 820, height: 1180 }, 'B');
  const cardState = (P, id) => P.page.evaluate(id => { const c = [...document.querySelectorAll('.card')].find(c => c.querySelector('[data-b="' + id + '"],[data-p="' + id + '"]')); return c ? c.className : null; }, id);

  await sql('delete from families');
  // 1. first run on phone A
  await A.page.goto(BASE + '/');
  await A.page.waitForSelector('[data-a="create"]', { timeout: 10000 });
  ok(await A.page.isHidden('nav.tabs'), 'tabs hidden before setup');
  await A.page.screenshot({ path: OUT + '/1-create.png' });
  await A.page.click('[data-a="create"]');
  await A.page.waitForSelector('#su-a', { timeout: 10000 });
  await A.page.fill('#su-a', 'Leo');
  await A.page.fill('#su-b', 'Max');
  await A.page.click('[data-a="setup"]');
  await A.page.waitForSelector('.card [data-a="start"]', { timeout: 10000 });
  const key = await A.page.evaluate(() => localStorage.getItem('twinfeeds.key'));
  ok(/^[a-f0-9]{40}$/.test(key || ''), 'family key stored: ' + key);
  ok(A.page.url().includes('?join=' + key), 'address bar keeps the family link');
  ok(await A.page.evaluate(k => document.getElementById('mf').href.endsWith('/api/manifest?join=' + k), key), 'manifest link carries the key');
  ok(await until(async () => (await sql('select count(*)::int n from babies'))[0].n === 2), 'both babies saved to the database');
  ok(await until(async () => (await A.page.textContent('#sync')).includes('Synced')), 'A shows Synced');
  ok(await A.page.isVisible('.todo'), 'finish-setting-up panel shown');
  const cfg = JSON.parse((await j('/api/config')).body);
  const sv = await sql("select v from tf_settings where k='vapid'");
  ok(cfg.db === true && sv.length === 1 && JSON.parse(sv[0].v).pub === cfg.vapid && cfg.vapid.length > 80, 'push key made once and kept in the database');
  const ver = await sql('select public.tf_version() v');
  ok(ver[0].v && ver[0].v.length === 12, 'schema applied by the app itself, version ' + ver[0].v);
  await A.page.screenshot({ path: OUT + '/2-home-A.png', fullPage: true });

  // 2. phone B joins with the link
  await B.page.goto(BASE + '/?join=' + key);
  await B.page.waitForSelector('.card [data-a="start"]', { timeout: 15000 });
  const namesB = await B.page.$$eval('.card .name', els => els.map(e => e.textContent));
  ok(namesB.join(',') === 'Leo,Max', 'B sees both babies: ' + namesB);

  // 3. A starts Leo, B sees it
  await A.page.click('.card [data-a="start"][data-b="a"]');
  ok((await cardState(A, 'a') || '').includes('feeding'), 'A: Leo feeding at once');
  ok(await until(async () => (await cardState(B, 'a') || '').includes('feeding'), 20000), 'B: Leo feeding after sync');

  // 4. B stops it, A sees it
  await B.page.waitForTimeout(900);
  await B.page.click('.card.feeding [data-a="stop"]');
  ok(!(await cardState(B, 'a') || '').includes('feeding'), 'B: stopped at once');
  ok(await until(async () => !(await cardState(A, 'a') || '').includes('feeding'), 20000), 'A: sees the stop');
  ok(/Leo’s feed/.test(await B.page.textContent('#sheet h2')), 'B: Stop opens the sheet for Leo’s feed');
  await B.page.click('#sheet [data-a="dok"]');
  ok(await B.page.isHidden('#sheet'), 'B: Done closes it');

  // 5. start both on B, stop both on A
  await B.page.click('[data-a="both"]');
  ok(await until(async () => (await A.page.$$('.card.duo')).length === 1, 20000), 'A: both feeding on one card after B started both');
  ok((await A.page.$$('.card')).length === 1 && /Leo and Max/.test(await A.page.textContent('.card.duo .name')), 'A: one card for the two of them');
  const sides = await sql("select baby, side, tandem is not null t from feeds where end_ms is null order by baby");
  ok(sides.length === 2 && sides[0].side && sides[1].side && sides[0].side !== sides[1].side && sides[0].t, 'tandem feeds use opposite sides: ' + JSON.stringify(sides));
  // one tap on the together card sets both
  await A.page.click('.card.duo [data-a="tmilk"][data-v="formula"]');
  ok(await until(async () => { const r = await sql("select milk, ml from feeds where end_ms is null and not deleted"); return r.length === 2 && r.every(x => x.milk === 'formula' && x.ml === null); }), 'formula saved for both, the amount left for when they finish');
  await A.page.click('.card.duo [data-a="stopBoth"]');
  ok(await until(async () => (await B.page.$$('.card.feeding')).length === 0, 20000), 'B: both stopped');
  ok(/Leo and Max’s feed/.test(await A.page.textContent('#sheet h2')), 'A: one sheet for the two of them: ' + await A.page.textContent('#sheet h2'));
  // an amount for each twin, both starting at 80 ml
  const tml = () => sql("select ml from feeds where tandem is not null and not deleted order by baby").then(r => r.map(x => x.ml).join(','));
  ok(await until(async () => await tml() === '80,80'), 'both bottles saved at 80 ml when stopped');
  await A.page.click('#sheet [aria-describedby="dM0v"][data-v="-1"]');
  await A.page.click('#sheet [aria-describedby="dM1v"][data-v="1"]');
  ok(await until(async () => await tml() === '70,90'), 'Leo − 10 and Max + 10: 70 ml and 90 ml: ' + await tml());
  // they started before Start was tapped: one start for the two of them, and − moves both back, to the 5 minutes on the clock;
  // the end stays at Stop
  const t0 = (await sql("select start_ms, end_ms from feeds where tandem is not null and not deleted order by baby")).map(r => [+r.start_ms, +r.end_ms]);
  ok(await A.page.textContent('#dS0') === 'Started' && !(await A.page.$('#dS1')), 'one start for the two of them, as they started together');
  const want = (Math.ceil(Math.floor(t0[0][0] / 6e4) / 5) - 5) * 5, wantT = await A.page.evaluate(t => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(t), want * 6e4);
  for (let i = 0; i < 5; i++) await A.page.click('#sheet [data-a="dstart"][data-v="-1"]');
  ok(await until(async () => { const r = (await sql("select start_ms, end_ms from feeds where tandem is not null and not deleted order by baby")).map(r => [+r.start_ms, +r.end_ms]); return r.length === 2 && r.every((x, i) => Math.floor(x[0] / 6e4) === want && x[1] === t0[i][1]); }), 'five taps on −: both started at ' + wantT + ', and both still end at Stop');
  ok((await A.page.textContent('#dS0v')).startsWith(wantT), 'the sheet shows ' + wantT + ': ' + await A.page.textContent('#dS0v'));
  await A.page.click('#sheet [data-a="dok"]');

  // 6. offline on A: change waits in the outbox, then syncs
  await A.ctx.setOffline(true);
  await A.page.click('.card [data-a="start"][data-b="b"]');
  ok(await until(async () => /Offline · 1 to send/.test(await A.page.textContent('#sync')), 8000), 'A offline: 1 change waiting');
  ok(!((await cardState(B, 'b')) || '').includes('feeding'), 'B does not see the offline change yet');
  await A.ctx.setOffline(false);
  await A.page.evaluate(() => dispatchEvent(new Event('online')));
  ok(await until(async () => (await cardState(B, 'b') || '').includes('feeding'), 25000), 'B sees it once A is back online');
  await A.page.click('.card.feeding [data-a="stop"]');
  ok(await A.page.textContent('#dM0v') === '80 ml', 'Max’s next bottle starts at 80 ml again, though he had 90 last time: ' + await A.page.textContent('#dM0v'));
  await A.page.click('#sheet [data-a="dok"]');

  // 7. reload A: opens straight from this phone's copy
  await A.page.reload();
  await A.page.waitForSelector('.card [data-a="start"]', { timeout: 5000 });
  ok(true, 'A reload shows the log');

  // 8. history edit on A, B sees the note
  await A.page.goto(BASE + '/?join=' + key + '#history');
  await A.page.waitForSelector('.hrow');
  await A.page.click('.hrow');
  await A.page.waitForSelector('#shN');
  await A.page.fill('#shN', 'big burp');
  await A.page.click('[data-a="ssave"]');
  ok(await until(async () => (await sql("select count(*)::int n from feeds where note='big burp'"))[0].n === 1), 'edited note saved');
  await B.page.goto(BASE + '/?join=' + key + '#history');
  ok(await until(async () => (await B.page.textContent('#view')).includes('big burp'), 20000), 'B history shows the note');
  const pairs = await B.page.$$eval('.hl li.pair', ls => ls.map(l => [...l.querySelectorAll('.hrow')].map(r => r.querySelector('.hn').textContent)));
  ok(pairs.length >= 1 && pairs.every(p => p.join(',') === 'Leo,Max'), 'History: twins fed together share one entry, a line each: ' + JSON.stringify(pairs));
  ok(!/together/.test(await B.page.textContent('.hl li.pair')), 'and it doesn’t also say together');

  // 9. delete and undo on B
  const before = (await sql('select count(*)::int n from feeds where not deleted'))[0].n;
  await B.page.click('.hrow');
  await B.page.click('[data-a="sdel"]');
  ok(await until(async () => (await sql('select count(*)::int n from feeds where not deleted'))[0].n === before - 1), 'delete reaches the database');
  await B.page.click('#toast [data-a="undo"]');
  ok(await until(async () => (await sql('select count(*)::int n from feeds where not deleted'))[0].n === before), 'undo restores it');

  // 10. a bad link on a third phone
  const C = await mk({ width: 390, height: 844 }, 'C');
  await C.page.goto(BASE + '/');
  await C.page.waitForSelector('#joinIn', { timeout: 10000 });
  await C.page.fill('#joinIn', BASE + '/?join=0000000000000000000000000000000000000000');
  await C.page.click('[data-a="join"]');
  ok(await until(async () => (await C.page.textContent('#joinErr')).includes('doesn’t open'), 8000), 'wrong link is refused');
  await C.page.fill('#joinIn', BASE + '/?join=' + key);
  await C.page.keyboard.press('Enter');
  ok(await until(async () => (await C.page.$$('.card .name')).length === 2, 15000), 'pasted link joins');
  await C.page.screenshot({ path: OUT + '/3-joined-C.png' });

  // 11. reminders from the server
  const now = Date.now();
  await sql(`update feeds set deleted=true; insert into feeds(family_id,id,baby,start_ms,end_ms,kind,side) select id,'remind1','a',${now - 185 * 60000},${now - 165 * 60000},'breast','L' from families; insert into feeds(family_id,id,baby,start_ms,end_ms,kind,milk) select id,'remind2','b',${now - 60 * 60000},${now - 50 * 60000},'bottle','formula' from families;`);
  const ns = JSON.parse((await j('/__newsub?key=' + key)).body);
  ok(ns.st === 200, 'push subscription saved');
  const r1 = JSON.parse((await j('/api/reminders', { method: 'POST', headers: { authorization: 'Bearer cron-test' } })).body);
  ok(r1.due === 1 && r1.sent === 1, 'reminder sent: ' + JSON.stringify(r1));
  let pushed = JSON.parse((await j('/__pushed')).body);
  const last = pushed[pushed.length - 1];
  ok(last && last.payload && last.payload.title === 'Time to feed Leo', 'payload decrypts: ' + JSON.stringify(last && last.payload));
  ok(last && last.payload && /right side next/.test(last.payload.body) && last.payload.key === key, 'body and snooze key: ' + (last && last.payload && last.payload.body));
  ok(last && last.urgency === 'high' && last.ttl === '1800' && last.auth === 'vapid ' && last.topic === 'feed-reminder', 'push headers ok: ' + JSON.stringify({ u: last.urgency, t: last.ttl, a: last.auth, topic: last.topic }));
  ok(r1.next && Date.parse(r1.next) > Date.now(), 'next check is in the future: ' + r1.next);
  const r2 = JSON.parse((await j('/api/reminders', { method: 'POST', headers: { authorization: 'Bearer cron-test' } })).body);
  ok(r2.waiting > 0 && r2.due === undefined, 'next run answers from memory, database left alone: ' + JSON.stringify(r2));
  const r2b = JSON.parse((await j('/api/reminders?force', { method: 'POST', headers: { authorization: 'Bearer cron-test' } })).body);
  ok(r2b.due === 0, 'no repeat when it does look');
  const unauth = await j('/api/reminders');
  ok(unauth.status === 401, 'reminders need the cron secret: ' + unauth.status);

  // 12. snooze from the notification
  const sn = await j('/api/snooze', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, babies: ['a'] }) });
  ok(sn.status === 200, 'snooze endpoint ok');
  const sz = (await sql("select snooze_until from babies where id='a'"))[0].snooze_until;
  ok(Math.abs(Number(sz) - (Date.now() + 15 * 60000)) < 10000, 'snooze stored 15 min ahead');
  await A.page.goto(BASE + '/?join=' + key + '#home');
  ok(await until(async () => (await A.page.textContent('[data-p="a"]')).startsWith('Snoozed'), 20000), 'A shows Leo snoozed');
  const bad = await j('/api/snooze', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: 'x'.repeat(20), babies: ['a'] }) });
  ok(bad.status === 403, 'snooze with a wrong key refused: ' + bad.status);
  // after the snooze ends, it reminds again
  await sql(`update babies set snooze_until=${Date.now() - 1000} where id='a'`);
  const r3 = JSON.parse((await j('/api/reminders', { method: 'POST', headers: { authorization: 'Bearer cron-test' } })).body);
  ok(r3.due === 1, 'reminds again after the snooze');

  // 13. test push + gone subscription cleanup
  const tp = await j('/api/test-push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, endpoint: ns.sub.endpoint }) });
  pushed = JSON.parse((await j('/__pushed')).body);
  ok(tp.status === 200 && pushed[pushed.length - 1].payload.title === 'Reminders are on', 'test push delivered');
  const gone = JSON.parse((await j('/__newsub?gone=1&key=' + key)).body);
  const tg = await j('/api/test-push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, endpoint: gone.sub.endpoint }) });
  const left = (await sql(`select count(*)::int n from push_subs where endpoint='${gone.sub.endpoint}'`))[0].n;
  ok(tg.status === 502 && left === 0, 'expired subscription removed');

  // 14. overdue + both babies in one message
  await sql(`update babies set snooze_until=null; delete from reminders_sent; update feeds set start_ms=${now - 240 * 60000}, end_ms=${now - 230 * 60000} where id='remind1'; update feeds set start_ms=${now - 260 * 60000}, end_ms=${now - 250 * 60000} where id='remind2'`);
  const r4 = JSON.parse((await j('/api/reminders?force', { method: 'POST', headers: { authorization: 'Bearer cron-test' } })).body);
  pushed = JSON.parse((await j('/__pushed')).body);
  ok(r4.due === 2 && pushed[pushed.length - 1].payload.title === 'Leo and Max are overdue', 'one combined overdue message: ' + pushed[pushed.length - 1].payload.title);

  // 14b. a feed logged in the app makes the next run look at the database again
  const w = JSON.parse((await j('/api/reminders', { method: 'POST', headers: { authorization: 'Bearer cron-test' } })).body);
  ok(w.waiting > 0, 'waiting between checks: ' + JSON.stringify(w));
  await A.page.goto(BASE + '/?join=' + key + '#home');
  await A.page.waitForSelector('.card [data-a="start"][data-b="a"]');
  await A.page.click('.card [data-a="start"][data-b="a"]');
  ok(await until(async () => (await sql("select count(*)::int n from feeds where end_ms is null and not deleted"))[0].n === 1), 'feed started from the app');
  const w2 = JSON.parse((await j('/api/reminders', { method: 'POST', headers: { authorization: 'Bearer cron-test' } })).body);
  ok(w2.due === 0 && w2.waiting === undefined, 'next run looked at the database after the change: ' + JSON.stringify(w2));
  await A.page.click('.card.feeding [data-a="stop"]');
  ok(await until(async () => (await sql("select count(*)::int n from feeds where end_ms is null and not deleted"))[0].n === 0), 'feed stopped');
  await A.page.click('#sheet [data-a="dok"]');

  // 15. reminders panel: headless Chromium has no push service, so stand in for the browser's push API
  await A.page.goto(BASE + '/?join=' + key + '#options');
  await A.page.waitForSelector('.panel h2');
  ok(/Notifications are blocked/.test(await A.page.textContent('#view')), 'blocked notifications explained');
  const P = await mk({ width: 412, height: 915 }, 'P');
  await P.ctx.addInitScript(() => {
    let perm = 'default', sub = null;
    Object.defineProperty(Notification, 'permission', { get: () => perm });
    Notification.requestPermission = async () => (perm = 'granted');
    PushManager.prototype.getSubscription = async function () { return sub; };
    PushManager.prototype.subscribe = async function (o) {
      const r = await (await fetch('/__newsub?key=' + localStorage.getItem('twinfeeds.key'))).json(), s = r.sub;
      sub = { endpoint: s.endpoint, options: { applicationServerKey: o.applicationServerKey.buffer }, toJSON: () => ({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }), unsubscribe: async () => { sub = null; return true; } };
      return sub;
    };
  });
  await P.page.goto(BASE + '/?join=' + key + '#home');
  await P.page.waitForSelector('.card');
  ok(await until(async () => (await P.page.textContent('.todo')).includes('Reminders on this phone'), 15000), 'home suggests turning on reminders');
  await P.page.goto(BASE + '/?join=' + key + '#options');
  await P.page.waitForSelector('[data-a="pushon"]', { timeout: 15000 });
  await P.page.screenshot({ path: OUT + '/4-options-P.png', fullPage: true });
  await P.page.click('[data-a="pushon"]');
  ok(await until(async () => !!(await P.page.$('.state'))), 'reminders turned on');
  const n0 = JSON.parse((await j('/__pushed')).body).length;
  await P.page.click('[data-a="pushtest"]');
  ok(await until(async () => { const pp = JSON.parse((await j('/__pushed')).body); return pp.length > n0 && pp[pp.length - 1].payload.title === 'Reminders are on'; }), 'Send a test reaches the push service');
  ok(await until(async () => /Test sent/.test(await P.page.textContent('#toast'))), 'test toast shown');
  await P.page.click('[data-a="pushoff"]');
  ok(await until(async () => !!(await P.page.$('[data-a="pushon"]'))), 'reminders turned off');

  await A.page.goto(BASE + '/?join=' + key + '#home');
  await A.page.waitForSelector('.card');
  await A.page.screenshot({ path: OUT + '/5-home-A.png', fullPage: true });
  await B.page.goto(BASE + '/?join=' + key + '#history');
  await B.page.waitForSelector('#tl svg rect');
  await B.page.screenshot({ path: OUT + '/7-history-B.png', fullPage: true });

  const st = JSON.parse((await j('/__stats')).body);
  console.log('rpc calls:', JSON.stringify(st.rpc), '; api calls:', JSON.stringify(st.api));
  ok(st.rpc.tf_sync > 0 && st.rpc.tf_put_feed > 0 && st.rpc.tf_put_baby > 0, 'database calls went through /api/rpc');
  const errs = [...A.errs, ...B.errs, ...C.errs, ...P.errs].filter(e => !/Failed to load resource|ERR_INTERNET_DISCONNECTED/i.test(e));
  ok(errs.length === 0, 'no page errors' + (errs.length ? ':\n  ' + errs.join('\n  ') : ''));
  await browser.close();
  console.log(failures ? failures + ' FAILED' : 'ALL PASSED');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
