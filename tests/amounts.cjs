// Amounts on bottle feeds, when a feed started and how long it took, and weekly weights,
// on a phone (375px) and an iPad, against the local server with a fixed family key.
const { chromium } = require('playwright');
const fs = require('fs');
const BASE = process.env.BASE || 'http://127.0.0.1:8797';
const KEY = 'fk0123456789abcdef0123456789abcdef012345';
const sql = q => fetch(BASE + '/__sql', { method: 'POST', body: q }).then(r => r.json());
const rpc = (fn, args) => fetch(BASE + '/api/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fn, args: { p_key: KEY, ...args } }) })
  .then(async r => ({ status: r.status, body: await r.text() }));
let fails = 0;
const ok = (b, m) => { console.log((b ? 'PASS ' : 'FAIL ') + m); if (!b) fails++; };
const until = async (fn, ms = 20000, step = 250) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await new Promise(r => setTimeout(r, step)); } return false; };

(async () => {
  await sql('delete from weights'); await sql('delete from feeds'); await sql('delete from babies');
  await rpc('tf_put_baby', { p: { id: 'a', name: 'Ana', color: '#5b47d6', interval: 180, order: 0 } });
  await rpc('tf_put_baby', { p: { id: 'b', name: 'Ben', color: '#1b7f45', interval: 180, order: 1 } });
  const browser = await chromium.launch();
  const errs = [];
  const mk = async (viewport, name, extra = {}) => {
    const ctx = await browser.newContext({ viewport, locale: 'en-GB', timezoneId: 'Europe/London', deviceScaleFactor: 1, ...extra });
    const page = await ctx.newPage();
    page.on('pageerror', e => errs.push(name + ' pageerror: ' + e));
    page.on('console', m => { if (m.type() === 'error') errs.push(name + ' console: ' + m.text()); });
    return { ctx, page };
  };
  const A = (await mk({ width: 375, height: 812 }, 'phone', { hasTouch: true, isMobile: true })).page;
  const B = (await mk({ width: 820, height: 1180 }, 'iPad')).page;
  for (const p of [A, B]) { await p.goto(BASE + '/?join=' + KEY); await p.waitForSelector('.card [data-a="start"][data-b="a"]', { timeout: 15000 }); }
  const feedRow = async () => (await sql("select ml, milk, kind, start_ms, end_ms from feeds where baby = 'a'"))[0];

  // 1. a bottle: nothing to pick while feeding; the sheet after Stop opens on 80 ml, and − and + move it 10 ml
  await A.tap('.card [data-a="start"][data-b="a"]');
  await A.waitForSelector('[data-a="stop"]');
  await A.tap('[data-a="type"][data-k="bottle"][data-v="formula"]');
  ok(await until(async () => (await feedRow()).milk === 'formula'), 'saved: a bottle of formula');
  ok(!(await A.$('.card .stp')) && !(await A.$('.card [data-a="ml"]')), 'no amount on the feeding card: it is set when the feed ends');
  // it started 25 minutes before Start was tapped
  for (let i = 0; i < 5; i++) await A.tap('.card [data-a="earlier"]');
  await A.waitForTimeout(300);
  await A.tap('[data-a="stop"]');
  await A.waitForSelector('#sheet [data-a="dok"]');
  ok(await A.textContent('#sheet h2') === 'Ana’s feed', 'Stop opens the sheet: ' + await A.textContent('#sheet h2'));
  const amt = () => A.$eval('#dM0v', e => e.textContent);
  ok(await amt() === '80 ml', 'a first bottle opens on 80 ml: ' + await amt());
  ok(await until(async () => (await feedRow()).ml === 80), 'and 80 ml is saved with the feed, with nothing tapped');
  const sb = await A.$$eval('#sheet .sb', els => els.map(e => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }));
  ok(sb.length === 6 && sb.every(b => b[0] >= 44 && b[1] >= 44), 'just − and + for when it started, when it ended and for the amount, each at least 44px: ' + JSON.stringify(sb));
  for (let i = 0; i < 3; i++) await A.tap('#sheet [data-a="dml"][data-v="1"]');
  ok(await amt() === '110 ml', 'three taps on + make 110 ml: ' + await amt());
  ok(await A.evaluate(() => document.activeElement && document.activeElement.dataset.a === 'dml' && document.activeElement.dataset.v === '1'), 'focus stays on +');
  await A.tap('#sheet [data-a="dml"][data-v="-1"]');
  ok(await amt() === '100 ml', 'a tap on − makes 100 ml: ' + await amt());
  await A.tap('#sheet [data-a="dml"][data-v="1"]');
  ok(await until(async () => (await feedRow()).ml === 110), 'saved: 110 ml');
  // the feed type is on the sheet too; the breast and back keeps the amount
  await A.tap('#sheet [data-a="dtype"][data-k="breast"][data-v="L"]');
  ok(!(await A.$('#dM0v')) && await until(async () => { const r = await feedRow(); return r.kind === 'breast' && r.ml === null; }), 'Left: a breast feed, with no amount');
  await A.tap('#sheet [data-a="dtype"][data-k="bottle"][data-v="formula"]');
  ok(await amt() === '110 ml' && await until(async () => { const r = await feedRow(); return r.kind === 'bottle' && r.milk === 'formula' && r.ml === 110; }), 'Formula again: back to 110 ml');
  // when it started: − moves the start to the 5 minutes before on the clock, + to the 5 after, the end stays at Stop,
  // and + straight after − puts it back
  const mn = t => Math.floor(t / 6e4), r0 = await feedRow(), S0 = +r0.start_ms, E0 = +r0.end_ms, lenM = r => mn(+r.end_ms) - mn(+r.start_ms), L0 = lenM(r0);
  const startNow = () => A.$eval('#dS0v', e => e.firstChild.textContent), lenSub = () => A.$eval('#dS0v small', e => e.textContent);
  const hhmm = m => A.evaluate(t => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(t), m * 6e4);
  ok(L0 >= 25 && L0 <= 26 && await A.textContent('#dS0') === 'Started' && await startNow() === await hhmm(mn(S0)), 'the sheet shows when it started: ' + await startNow());
  ok(await lenSub() === L0 + 'm feed', 'with how long it was under it: ' + await lenSub());
  const down = Math.ceil(mn(S0) / 5) * 5 - 5, up = Math.floor(mn(S0) / 5) * 5 + 5;
  await A.tap('#sheet [data-a="dstart"][data-v="-1"]');
  ok(await until(async () => { const r = await feedRow(); return mn(+r.start_ms) === down && +r.end_ms === E0; }) && await startNow() === await hhmm(down), '−: it started at ' + await hhmm(down) + ', on the 5 minutes before, and still ended at Stop');
  ok(await lenSub() === (mn(E0) - down) + 'm feed', 'so the feed is longer: ' + await lenSub());
  ok(await A.evaluate(() => document.activeElement && document.activeElement.dataset.a === 'dstart' && document.activeElement.dataset.v === '-1'), 'focus stays on −');
  await A.tap('#sheet [data-a="dstart"][data-v="1"]');
  ok(await until(async () => { const r = await feedRow(); return +r.start_ms === S0 && +r.end_ms === E0; }) && await startNow() === await hhmm(mn(S0)), '+ puts it back as it was started');
  await A.tap('#sheet [data-a="dstart"][data-v="1"]');
  ok(await until(async () => { const r = await feedRow(); return mn(+r.start_ms) === up && +r.end_ms === E0; }) && await startNow() === await hhmm(up), '+ again: it started later, at ' + await hhmm(up) + ', and still ended at Stop');
  await A.tap('#sheet [data-a="dstart"][data-v="-1"]');
  ok(await until(async () => { const r = await feedRow(); return +r.start_ms === S0 && +r.end_ms === E0; }), 'and − puts it back again');
  // when it ended: − moves the end to the 5 minutes before on the clock, for a Stop tapped late, and + puts it back
  const endNow = () => A.$eval('#dEv', e => e.firstChild.textContent);
  ok(await A.textContent('#dE') === 'Ended' && await endNow() === await hhmm(mn(E0)), 'and when it ended: ' + await endNow());
  const eDown = Math.ceil(mn(E0) / 5) * 5 - 5;
  await A.tap('#sheet [data-a="dend"][data-v="-1"]');
  ok(await until(async () => { const r = await feedRow(); return mn(+r.end_ms) === eDown && +r.start_ms === S0; }) && await endNow() === await hhmm(eDown), 'Ended −: it ended at ' + await hhmm(eDown) + ', and the start stays');
  ok(await lenSub() === (eDown - mn(S0)) + 'm feed', 'so the feed is shorter: ' + await lenSub());
  await A.tap('#sheet [data-a="dend"][data-v="1"]');
  ok(await until(async () => { const r = await feedRow(); return +r.end_ms === E0 && +r.start_ms === S0; }) && await endNow() === await hhmm(mn(E0)), 'Ended +: back to when Stop was tapped');
  // a phone still on the old page sends no amount when it saves the feed: the amount stays
  const old = await rpc('tf_put_feed', { p: { id: (await sql("select id from feeds where baby = 'a'"))[0].id, baby: 'a', start: S0, end: E0, kind: 'bottle', milk: 'formula', note: 'sleepy' } });
  ok(old.status === 200 && (await feedRow()).ml === 110, 'a save without an amount (an older phone) keeps 110 ml');

  // 2. Done, then change how long it took, straight from the toast
  await A.tap('#sheet [data-a="dok"]');
  await A.waitForSelector('#toast [data-a="edit"]');
  ok(/^Ana fed /.test(await A.textContent('#toast span')), 'toast after Done: ' + await A.textContent('#toast'));
  await A.tap('#toast [data-a="edit"]');
  await A.waitForSelector('#sheet [data-a="sadj"]');
  ok(await A.isHidden('#toast'), 'the toast closes when the sheet opens');
  ok(await A.textContent('#shMlv') === '110 ml', 'the edit sheet shows 110 ml, with the same − and +');
  const len = () => A.textContent('#shL').then(t => t.trim());
  const m0 = parseInt(await len(), 10);
  ok(m0 === L0, 'how long it took: ' + await len());
  await A.tap('#sheet [data-a="sadj"][data-v="5"]');
  await A.tap('#sheet [data-a="sadj"][data-v="5"]');
  ok(await len() === (m0 + 10) + 'm', 'two taps on + add 10 minutes: ' + await len());
  ok(await A.evaluate(() => document.activeElement && document.activeElement.dataset.a === 'sadj'), 'focus stays on +');
  await A.tap('#sheet [data-a="sadj"][data-v="-5"]');
  ok(await len() === (m0 + 5) + 'm', 'one tap on − takes 5 off: ' + await len());
  await A.tap('#sheet [data-a="sdur"][data-v="20"]');
  ok(await len() === '20m', 'the 20 min button: ' + await len());
  const ends = await A.evaluate(() => [document.getElementById('shS').value, document.getElementById('shE').value]);
  await A.tap('#sheet [data-a="ssave"]');
  ok(await until(async () => { const r = await feedRow(); return Math.round((r.end_ms - r.start_ms) / 60000) === 20; }), 'saved: the feed lasted 20 minutes');
  const r1 = await feedRow();
  const shown = await A.evaluate(v => new Date(v).getTime(), ends[0]);
  ok(Math.floor(+r1.start_ms / 6e4) * 6e4 === shown, 'it starts as the sheet showed and ends 20 minutes after (' + ends.join(' to ') + ')');
  ok(r1.ml === 110, 'the amount is kept');
  // typing an end time updates how long, as you type
  await A.tap('.card .facts [data-a="edit"]');
  await A.waitForSelector('#shE');
  const e2 = await A.evaluate(() => { const s = document.getElementById('shS').value; const [d, t] = s.split('T'); const [h, m] = t.split(':').map(Number); const x = new Date(d + 'T00:00'); x.setHours(h, m + 45); const p = n => String(n).padStart(2, '0'); return x.getFullYear() + '-' + p(x.getMonth() + 1) + '-' + p(x.getDate()) + 'T' + p(x.getHours()) + ':' + p(x.getMinutes()); });
  await A.fill('#shE', e2);
  ok(await len() === '45m', 'typing an end time 45 minutes after the start shows 45m: ' + await len());
  await A.tap('#sheet [data-a="close"]');

  // 3. the card, the next suggestion, History and the other phone
  const facts = await A.textContent('.card .facts');
  ok(/Bottle · formula · 110 ml · 20m/.test(facts), 'the card shows the last feed: ' + facts.replace(/\s+/g, ' '));
  const sg = await A.textContent('.card [data-a="start"][data-b="a"]');
  ok(/Bottle · formula/.test(sg) && !/ml/.test(sg), 'the next feed suggests a bottle of formula, and leaves the amount for when it ends: ' + sg);
  ok(await until(async () => /110 ml/.test(await B.textContent('.card')), 25000), 'the iPad shows the amount after it syncs');

  // 4. Health: milk from bottles
  await A.goto(BASE + '/?join=' + KEY + '#health');
  await A.waitForSelector('table.cmp');
  const sumRows = await A.$$eval('.cmp tbody tr', els => els.map(e => [...e.children].map(c => c.textContent.trim())));
  const sumRow = k => sumRows.find(r => r[0] === k) || [];
  ok(sumRow('Bottle milk')[1] === '110 ml' && !sumRows.some(r => r[0] === 'Per bottle') && sumRow('Bottle milk')[2] === '–', 'Health: Ana’s column has bottle milk 110 ml, and no per bottle row for a single bottle: ' + JSON.stringify(sumRows));

  // 5. weights
  const day = n => A.evaluate(n => { const d = new Date(); d.setDate(d.getDate() - n); const p = x => String(x).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); }, n);
  const [d0, d7] = [await day(0), await day(7)];
  ok(/Weigh them each week/.test(await A.textContent('#view')), 'an empty Weight panel says what to do');
  await A.tap('[data-a="wadd"]');
  await A.waitForSelector('#wGa');
  await A.fill('#wD', d7); await A.fill('#wGa', '3,2'); await A.fill('#wGb', '3010');
  await A.tap('[data-a="wsave"]');
  ok(await until(async () => (await sql('select count(*)::int n from weights'))[0].n === 2), 'two weights saved: 3,2 kg and 3010 g');
  await A.tap('[data-a="wadd"]');
  await A.waitForSelector('#wGa');
  ok(await A.inputValue('#wD') === d0, 'a new weight is for today');
  await A.fill('#wGa', 'heavy');
  await A.tap('[data-a="wsave"]');
  ok(/Check Ana’s weight/.test(await A.textContent('#shErr')), 'wrong input is explained: ' + await A.textContent('#shErr'));
  await A.fill('#wGa', '3.45');
  await A.press('#wGa', 'Enter'); // Enter saves; Ben left blank
  ok(await until(async () => (await sql("select grams from weights where baby = 'a' order by day desc limit 1"))[0].grams === 3450), 'Enter saves; only Ana is weighed today');
  const db = await sql('select baby, day::text d, grams g from weights order by day, baby');
  ok(JSON.stringify(db) === JSON.stringify([{ baby: 'a', d: d7, g: 3200 }, { baby: 'b', d: d7, g: 3010 }, { baby: 'a', d: d0, g: 3450 }]), 'weights in the database: ' + JSON.stringify(db));
  await A.waitForSelector('#wfig svg .wln');
  const tl = await A.$$eval('.tiles.two .tile', els => els.map(e => e.textContent));
  ok(tl[0].includes('3.45 kg') && tl[0].includes('+250 g in 7 days') && tl[0].includes('About 36 g a day') && !/last time/.test(tl[0]), 'Ana: 3.45 kg, +250 g in 7 days, about 36 g a day, and nothing to compare with yet: ' + tl[0]);
  ok(tl[1].includes('3.01 kg'), 'Ben: 3.01 kg: ' + tl[1]);
  const chart = await A.evaluate(() => { const s = document.querySelector('#wfig svg'); return { lines: s.querySelectorAll('.wln').length, circles: s.querySelectorAll('circle.wpt').length, squares: s.querySelectorAll('rect.wpt').length, names: [...s.querySelectorAll('.nm')].map(t => t.textContent), label: s.getAttribute('aria-label') }; });
  ok(chart.lines === 1 && chart.circles === 2 && chart.squares === 1, 'chart: one line for Ana (circles), a square for Ben: ' + JSON.stringify(chart));
  ok(chart.names.join(',') === 'Ana,Ben', 'each baby is named at the end of the line');
  ok(/Ana: 3.20 kg on .*, 3.45 kg on /.test(chart.label), 'the chart has a text summary: ' + chart.label);
  const rows = await A.$$eval('.wt tbody tr', els => els.map(e => e.textContent));
  ok(rows.length === 2 && rows[0].startsWith('Today') && rows[0].includes('3.45 kg +250 g') && rows[1].includes('3.20 kg') && rows[1].includes('3.01 kg'), 'the table lists each day, with the change since the weighing before: ' + JSON.stringify(rows));
  // a tap on the chart shows the nearest day, and it stays through a background sync
  await A.$eval('#wfig', e => e.scrollIntoView({ block: 'center' }));
  const bb = await (await A.$('#wfig')).boundingBox();
  await A.tap('#wfig svg', { position: { x: bb.width - 90, y: 60 } });
  await A.waitForSelector('#wfig .wtip:not([hidden])', { timeout: 5000 });
  const tip = await A.textContent('#wfig .wtip');
  ok(/Today/.test(tip) && /Ana 3.45 kg/.test(tip) && /Ben –/.test(tip), 'tooltip lists both babies: ' + tip);
  await A.waitForTimeout(11000);
  ok(await A.isVisible('#wfig .wtip'), 'the tooltip stays through a background sync');
  await A.tap('.wt thead th');
  ok(await A.isHidden('#wfig .wtip'), 'a tap anywhere else hides it');
  // keyboard
  await A.focus('#wfig svg');
  await A.keyboard.press('Home');
  ok(/Ana 3.20 kg/.test(await A.textContent('#wfig .wtip')) && /Ben 3.01 kg/.test(await A.textContent('#wfig .wtip')), 'Home steps to the first weighing');
  await A.keyboard.press('End');
  ok(/Today/.test(await A.textContent('#wfig .wtip')), 'End steps to the latest');
  // edit, delete and undo
  await A.tap('.wt tbody tr:first-child [data-a="wedit"]');
  await A.waitForSelector('#wGa');
  ok((await A.textContent('#shT')).includes('Ana’s weight') && await A.inputValue('#wGa') === '3.45', 'editing shows Ana’s weight: 3.45');
  await A.fill('#wGa', '3.5'); await A.tap('[data-a="wsave"]');
  ok(await until(async () => (await sql(`select grams from weights where baby = 'a' and day = '${d0}'`))[0].grams === 3500), 'changed to 3.5 kg');
  await A.tap('.wt tbody tr:last-child td:last-child [data-a="wedit"]');
  await A.waitForSelector('[data-a="wdel"]');
  await A.tap('[data-a="wdel"]');
  ok(await until(async () => (await sql("select count(*)::int n from weights where baby = 'b' and not deleted"))[0].n === 0), 'Ben’s weight deleted');
  await A.tap('#toast [data-a="undo"]');
  ok(await until(async () => (await sql("select count(*)::int n from weights where baby = 'b' and not deleted"))[0].n === 1), 'Undo brings it back');
  await A.tap('[data-a="wadd"]');
  await A.waitForSelector('#wD');
  const future = await day(-2);
  await A.fill('#wD', future); await A.fill('#wGa', '3.6'); await A.tap('[data-a="wsave"]');
  ok(/future/.test(await A.textContent('#shErr')), 'a day in the future is refused');
  await A.keyboard.press('Escape');
  // the iPad gets the weights too
  await B.goto(BASE + '/?join=' + KEY + '#health');
  ok(await until(async () => (await B.$$('#wfig svg .wpt')).length === 3, 25000), 'the iPad draws the same weights');

  // 6. a phone whose saved copy is from before weights fetches everything once
  const now = JSON.parse((await rpc('tf_sync', { p_since: new Date().toISOString() })).body).now;
  const C = (await mk({ width: 390, height: 844 }, 'upgraded phone')).page;
  await C.addInitScript(([key, since]) => {
    if (sessionStorage.getItem('seeded')) return; sessionStorage.setItem('seeded', '1');
    localStorage.setItem('twinfeeds.key', key);
    localStorage.setItem('twinfeeds.cache', JSON.stringify({ key, since, babies: { a: { name: 'Ana', color: '#5b47d6', interval: 180, order: 0 }, b: { name: 'Ben', color: '#1b7f45', interval: 180, order: 1 } }, feeds: [] }));
  }, [KEY, now]);
  await C.goto(BASE + '/#health');
  ok(await until(async () => (await C.$$('.wt tbody tr')).length === 2), 'an updated phone shows weights added before it updated');

  // 7. light only: on a phone set to dark mode the chart keeps each twin's own colour
  const Dk = (await mk({ width: 820, height: 1180 }, 'dark phone', { colorScheme: 'dark' })).page;
  await Dk.goto(BASE + '/?join=' + KEY + '#health');
  await Dk.waitForSelector('#wfig svg .wln');
  const stroke = await Dk.$eval('#wfig .wln', e => getComputedStyle(e).stroke);
  ok(stroke === 'rgb(91, 71, 214)', 'on a phone in dark mode, Ana’s line keeps her violet: ' + stroke);

  // 7b. a feed's length always matches its times as shown: 12:36:40 to 13:02:10 reads 26m, not 25m
  const ls = Math.floor((Date.now() - 3 * 3600000) / 60000) * 60000 + 40000;
  ok((await rpc('tf_put_feed', { p: { id: 'lenchk1', baby: 'b', start: ls, end: ls + 25.5 * 60000, kind: 'breast', side: 'L' } })).status === 200, 'a feed whose times have seconds in them is saved');
  await A.goto(BASE + '/?join=' + KEY + '#history');
  await A.waitForSelector('.hrow[data-f="lenchk1"]');
  const hr = (await A.textContent('.hrow[data-f="lenchk1"]')).replace(/\s+/g, ' ');
  // en-GB writes morning times as 9:03, so the hour may be one digit
  ok(/– \d{1,2}:\d\d/.test(hr) && /26m/.test(hr), 'History gives it 26 minutes, the gap between its times: ' + hr);
  await A.tap('.hrow[data-f="lenchk1"]');
  await A.waitForSelector('#shL');
  ok(await len() === '26m', 'the sheet agrees: ' + await len());
  await A.tap('#sheet [data-a="sadj"][data-v="5"]');
  const se = await A.evaluate(() => [document.getElementById('shS').value, document.getElementById('shE').value]);
  const mins = v => { const [h, m] = v.split('T')[1].split(':').map(Number); return h * 60 + m; };
  ok(await len() === '31m' && (mins(se[1]) - mins(se[0]) + 1440) % 1440 === 31, '+5 min makes it 31m, and the times shown are 31 minutes apart: ' + se.join(' to '));
  await A.tap('#sheet [data-a="close"]');

  // 7c. the time since the last feed stays inside the ring, on the phone and the iPad
  const ringRoom = pg => pg.evaluate(() => {
    const el = document.querySelector('.card [data-e="b"]');
    if (!el || !/h/.test(el.textContent)) return null;
    const d = el.closest('.dial').getBoundingClientRect(), cx = d.left + d.width / 2, cy = d.top + d.height / 2;
    const r = document.createRange(); r.selectNodeContents(el); const tr = r.getBoundingClientRect();
    const cs = getComputedStyle(el), cv = document.createElement('canvas').getContext('2d');
    cv.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
    const m = cv.measureText(el.textContent), base = tr.top + m.fontBoundingBoxAscent;
    const xs = [tr.left - m.actualBoundingBoxLeft, tr.left + m.actualBoundingBoxRight], ys = [base - m.actualBoundingBoxAscent, base + m.actualBoundingBoxDescent];
    const far = Math.max(...xs.flatMap(x => ys.map(y => Math.hypot(x - cx, y - cy))));
    return { text: el.textContent, size: cs.fontSize, room: +((46 - 5) * d.width / 112 - far).toFixed(1) };
  });
  for (const [pg, name] of [[A, 'phone'], [B, 'iPad']]) {
    await pg.goto(BASE + '/?join=' + KEY);
    await pg.evaluate(() => document.fonts.ready);
    let rr = null;
    await until(async () => (rr = await ringRoom(pg)) !== null, 15000);
    ok(rr && rr.room >= 2, 'on the ' + name + ', Ben’s time since his last feed sits inside the ring: ' + JSON.stringify(rr));
  }

  // 7d. how fast against last time, and the longest stretch at night
  // Ana weighed 3.0 kg two weeks ago: +200 g in the week before, then +300 g, so 29 g a day, then 43
  ok((await rpc('tf_put_weight', { p: { id: 'w14', baby: 'a', day: await day(14), g: 3000 } })).status === 200, 'an older weight is saved');
  // Ben fed at 21:00 and 23:30 the night before yesterday, then 3:40, 6:10 and 9:00 yesterday: his longest at night is 23:30 to 3:40
  const nt = await A.evaluate(() => { const d = new Date(), t = (n, h, m) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, h, m).getTime(); return [t(-2, 21, 0), t(-2, 23, 30), t(-1, 3, 40), t(-1, 6, 10), t(-1, 9, 0)]; });
  for (const [i, st] of nt.entries()) await rpc('tf_put_feed', { p: { id: 'night' + i, baby: 'b', start: st, end: st + 20 * 60000, kind: 'breast', side: i % 2 ? 'L' : 'R' } });
  const gap = nt[2] - nt[1], hm = Math.floor(gap / 3600000) + 'h ' + String(Math.floor(gap / 60000) % 60).padStart(2, '0') + 'm';
  await A.goto(BASE + '/?join=' + KEY + '#health');
  ok(await until(async () => /About 43 g a day, up from 29 last time/.test(await A.textContent('.tiles.two .tile'))), 'Ana’s weight card: about 43 g a day, up from 29 last time: ' + await A.textContent('.tiles.two .tile'));
  await A.tap('[data-a="hper"][data-v="yesterday"]');
  const nightRow = async () => (await A.$$eval('.cmp tbody tr', els => els.map(e => [...e.children].map(c => c.textContent.trim())))).find(r => r[0] === 'Longest at night') || [];
  ok(await until(async () => { const r = await nightRow(); return r[1] === '–' && r[2] === hm + '23:30–3:40'; }), 'Yesterday: Ben’s longest at night is ' + hm + ', 23:30 to 3:40, and Ana has none: ' + JSON.stringify(await nightRow()));
  await A.tap('[data-a="hper"][data-v="week"]');
  const wd = await A.evaluate(n => new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(n), nt[1]);
  ok(await until(async () => (await nightRow())[2] === hm + wd + ' night'), 'This week says which night it was, ' + wd + ' night: ' + JSON.stringify(await nightRow()));

  // 8. the CSV has the amounts and the weights
  await A.goto(BASE + '/?join=' + KEY + '#options');
  await A.waitForSelector('[data-a="csv"]');
  const [dl] = await Promise.all([A.waitForEvent('download'), A.tap('[data-a="csv"]')]);
  const text = fs.readFileSync(await dl.path(), 'utf8');
  const lines = text.replace(/^\uFEFF/, '').split('\r\n');
  ok(lines[0] === 'Date,Baby,Start,End,Duration (min),Type,Side or milk,Amount (ml),Note,Fed together', 'CSV header: ' + lines[0]);
  ok(lines.some(l => /,Ana,.*,20,Bottle,Formula,110,/.test(l)), 'CSV row has 110 ml');
  ok(lines.some(l => /,Ben,\d\d:\d\d,\d\d:\d\d,26,Breast,/.test(l)), 'CSV gives the feed with seconds 26 minutes too');
  ok(lines.includes('Date,Baby,Weight (kg)') && lines.includes(d0 + ',Ana,3.500') && lines.includes(d7 + ',Ben,3.010'), 'CSV lists the weights');

  // 9. straight after Stop, a feed goes back at most 4 hours, and Still feeding keeps a start that was moved
  const s9 = Date.now() - 4 * 3600000, row9 = async () => (await sql("select start_ms, end_ms from feeds where id = 'long9'"))[0];
  // his feed with seconds in it moves 3 hours back, so this is his latest
  await rpc('tf_put_feed', { p: { id: 'lenchk1', baby: 'b', start: ls - 3 * 3600000, end: ls - 3 * 3600000 + 25.5 * 60000, kind: 'breast', side: 'L' } });
  ok((await rpc('tf_put_feed', { p: { id: 'long9', baby: 'b', start: s9, end: null, kind: 'breast', side: 'L' } })).status === 200, 'Ben has been feeding for 4 hours');
  await A.goto(BASE + '/?join=' + KEY);
  await A.waitForSelector('.card [data-a="stop"][data-f="long9"]');
  await A.tap('.card [data-a="stop"][data-f="long9"]');
  await A.waitForSelector('#sheet [data-a="dok"]');
  const less = '#sheet [data-a="dstart"][data-v="-1"]', more = '#sheet [data-a="dstart"][data-v="1"]';
  ok(await A.isDisabled(less) && await A.isEnabled(more), 'after 4 hours, − is off, as a feed is never longer, and + is on');
  await A.tap(more);
  ok(await until(async () => { const r = await row9(); return r.end_ms !== null && +r.start_ms > s9; }) && await A.isEnabled(less), '+ moves the start later, and − is back on');
  // they forgot to stop: holding − on Ended keeps moving it back, 5 minutes at a time, and letting go stops it
  const e9 = +(await row9()).end_ms, endTxt = () => A.$eval('#dEv', e => e.firstChild.textContent), eb = await (await A.$('#sheet [data-a="dend"][data-v="-1"]')).boundingBox();
  const was = await endTxt();
  await A.mouse.move(eb.x + eb.width / 2, eb.y + eb.height / 2); await A.mouse.down(); await A.waitForTimeout(1500); await A.mouse.up();
  await A.waitForTimeout(400);
  const held = await endTxt(); await A.waitForTimeout(1000);
  ok(held !== was && await endTxt() === held, 'holding − on Ended moves it back until you let go: ' + was + ' to ' + held);
  ok(await until(async () => { const r = await row9(); return r.end_ms !== null && +r.end_ms <= e9 - 10 * 60000; }), 'and the end saved is at least 10 minutes earlier');
  const moved = +(await row9()).start_ms;
  await A.tap('#sheet [data-a="dopen"]');
  ok(await until(async () => { const r = await row9(); return r.end_ms === null && +r.start_ms === moved; }), 'Still feeding: Ben is feeding again, from the start that was set');
  const live9 = (await A.textContent('.card.feeding')).replace(/\s+/g, ' ');
  ok(live9.includes('Started ' + await hhmm(mn(moved))), 'and his card says so: ' + live9);

  ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
  await browser.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
