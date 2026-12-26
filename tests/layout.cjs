// How the screens fit, on a 375px phone, a Pixel (412px) and an iPad, against the local server with a fixed family key:
// both twins in view while one feeds, one card in view when they feed together, Save and Looks right always in reach
// in a sheet, a top bar that never runs into itself,
// the naming screen without tabs, the Summary as one table, and night colours that stay visible.
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://127.0.0.1:8797';
const KEY = 'fk0123456789abcdef0123456789abcdef012345';
const sql = q => fetch(BASE + '/__sql', { method: 'POST', body: q }).then(r => r.json());
const rpc = (fn, args) => fetch(BASE + '/api/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fn, args: { p_key: KEY, ...args } }) })
  .then(async r => ({ status: r.status, body: await r.text() }));
let fails = 0;
const ok = (b, m) => { console.log((b ? 'PASS ' : 'FAIL ') + m); if (!b) fails++; };
const until = async (fn, ms = 20000, step = 250) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await new Promise(r => setTimeout(r, step)); } return false; };
const PHONE = { hasTouch: true, isMobile: true };
const TWINS = [{ id: 'a', name: 'Ana', color: '#5b47d6', interval: 180, order: 0 }, { id: 'b', name: 'Ben', color: '#1b7f45', interval: 180, order: 1 }];

// Where Ben's card, his ring and the floating tabs are on screen.
const benBox = pg => pg.evaluate(() => {
  const r = e => { const b = e.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom) }; };
  const card = document.querySelector('[data-p="b"]').closest('.card'), dial = card.querySelector('.dial');
  return { card: r(card), dial: dial ? r(dial) : null, tabs: Math.round(document.querySelector('nav.tabs').getBoundingClientRect().top) };
});
// The top bar's items in order: none may overlap the next, overflow its own box or leave the screen.
const barCheck = pg => pg.evaluate(() => {
  const items = [...document.querySelector('.bar').children].filter(e => e.offsetParent !== null);
  const boxes = items.map(e => { const b = e.getBoundingClientRect(); return { id: e.id || e.className, l: b.left, r: b.right, spill: e.scrollWidth > e.clientWidth + 1 }; });
  const clash = boxes.some((b, i) => b.spill || b.r > innerWidth || (i && boxes[i - 1].r > b.l + 0.5));
  return { clash, name: getComputedStyle(document.querySelector('.brand span')).display !== 'none', quiet: document.querySelector('#sync span').className === 'vh', items: boxes.map(b => b.id + ':' + Math.round(b.l) + '-' + Math.round(b.r)).join(' ') };
});

(async () => {
  await sql('delete from weights'); await sql('delete from feeds'); await sql('delete from babies');
  for (const b of TWINS) await rpc('tf_put_baby', { p: b });
  const browser = await chromium.launch();
  const errs = [];
  const mk = async (viewport, name, extra = {}) => {
    const ctx = await browser.newContext({ viewport, locale: 'en-GB', timezoneId: 'Europe/London', deviceScaleFactor: 1, ...extra });
    const page = await ctx.newPage();
    page.on('pageerror', e => errs.push(name + ' pageerror: ' + e));
    // the offline step expects failed requests
    page.on('console', m => { if (m.type() === 'error' && !/ERR_INTERNET_DISCONNECTED/.test(m.text())) errs.push(name + ' console: ' + m.text()); });
    return { ctx, page };
  };
  const open = async (pg, hash = '') => { await pg.goto(BASE + '/?join=' + KEY + hash); await pg.evaluate(() => document.fonts.ready); };

  // 1. before the first feed, each card is the baby's name and a big Start button, nothing more
  const P = (await mk({ width: 375, height: 812 }, 'phone', PHONE)).page;
  await open(P);
  await P.waitForSelector('.card [data-a="start"][data-b="b"]');
  const empty = await P.$$eval('.card', cs => cs.map(c => ({ dial: !!c.querySelector('.dial'), text: c.innerText.replace(/\s+/g, ' ').trim() })));
  ok(empty.length === 2 && empty.every(c => !c.dial && /^(Ana|Ben) No feeds yet Start feed$/.test(c.text)), 'before any feed, each card is a name and a Start button: ' + JSON.stringify(empty));
  ok(await P.isVisible('.todo') && await P.evaluate(() => document.querySelector('.cards').compareDocumentPosition(document.querySelector('.todo')) === Node.DOCUMENT_POSITION_FOLLOWING), 'setting up comes after the twins’ cards');

  // 2. Ana feeding, Ben due: Ben's card stays in view above the tabs while Ana's is open
  const t = Date.now();
  await rpc('tf_put_feed', { p: { id: 'lb1', baby: 'b', start: t - 195 * 60000, end: t - 165 * 60000, kind: 'breast', side: 'R' } });
  await rpc('tf_put_feed', { p: { id: 'la1', baby: 'a', start: t - 18 * 60000, end: null, kind: 'breast', side: 'L' } });
  for (const [vp, name] of [[{ width: 375, height: 812 }, '375 phone'], [{ width: 412, height: 915 }, 'Pixel']]) {
    const pg = (await mk(vp, name, PHONE)).page;
    await open(pg);
    await pg.waitForSelector('.card [data-a="stop"]');
    let r = await benBox(pg);
    ok(r.card.top >= 0 && r.card.bottom <= r.tabs, name + ': while Ana feeds, all of Ben’s card is in view above the tabs: ' + JSON.stringify(r));
    // a bottle adds the row of amounts
    await pg.tap('[data-a="type"][data-k="bottle"][data-v="bm"]');
    await pg.waitForSelector('.card .mls');
    r = await benBox(pg);
    ok(name === 'Pixel' ? r.card.bottom <= r.tabs : r.dial.bottom <= r.tabs, name + ': with a bottle on Ana’s card, Ben’s ' + (name === 'Pixel' ? 'card' : 'ring') + ' is still in view: ' + JSON.stringify(r));
    if (name === '375 phone') {
      const ml = await pg.$$eval('.card .mls [data-a="ml"]', els => els.map(e => { const b = e.getBoundingClientRect(); return [Math.round(b.top), +b.width.toFixed(1)]; }));
      ok(new Set(ml.map(b => b[0])).size === 1 && ml.every(b => b[1] >= 44), 'the six amounts fit on one row, each at least 44px wide: ' + JSON.stringify(ml));
      const notes = await pg.$eval('.card.feeding .notes', e => ({ h: e.clientHeight, sw: e.scrollWidth, cw: e.clientWidth }));
      ok(notes.sw > notes.cw && notes.h < 60, 'the notes are one row that scrolls sideways: ' + JSON.stringify(notes));
    }
    await pg.tap('[data-a="type"][data-k="breast"][data-v="L"]');
    ok(await until(async () => (await sql("select kind from feeds where id = 'la1'"))[0].kind === 'breast'), name + ': back to a breast feed');
    await pg.context().close();
  }

  // 3. Save stays on screen in a long sheet, and a problem shows right by it
  await open(P);
  await P.waitForSelector('.card [data-a="stop"]');
  await P.tap('[data-a="add"]');
  await P.waitForSelector('#sheet [data-a="ssave"]');
  const sv = await P.evaluate(() => { const b = document.querySelector('#sheet [data-a="ssave"]').getBoundingClientRect(), s = document.querySelector('.sheet-in'); return { top: Math.round(b.top), bottom: Math.round(b.bottom), vh: innerHeight, scrolls: s.scrollHeight > s.clientHeight }; });
  ok(sv.scrolls && sv.top >= 0 && sv.bottom <= sv.vh, 'Add a feed: the sheet scrolls, and Save is on screen without scrolling: ' + JSON.stringify(sv));
  await P.fill('#shS', '');
  await P.tap('#sheet [data-a="ssave"]');
  const er = await P.evaluate(() => { const e = document.getElementById('shErr'), b = e.getBoundingClientRect(); return { text: e.textContent, top: Math.round(b.top), bottom: Math.round(b.bottom), vh: innerHeight }; });
  ok(er.text === 'Pick a start time.' && er.top >= 0 && er.bottom <= er.vh, 'a problem shows next to Save, in view: ' + JSON.stringify(er));
  const end = await P.evaluate(() => { const s = document.querySelector('.sheet-in'); s.scrollTop = s.scrollHeight; const last = [...s.querySelectorAll('[data-a="snote"]')].pop().getBoundingClientRect(), foot = s.querySelector('.sh-foot').getBoundingClientRect(); return { last: Math.round(last.bottom), foot: Math.round(foot.top) }; });
  ok(end.last <= end.foot, 'scrolled to the end, nothing is hidden under Save: ' + JSON.stringify(end));
  await P.keyboard.press('Escape');

  // 4. both feeding: both timers in view on the 375 phone
  const lb2 = { id: 'lb2', baby: 'b', start: Date.now() - 60000, end: null, kind: 'breast', side: 'L' };
  await rpc('tf_put_feed', { p: lb2 });
  await open(P);
  await P.waitForFunction(() => document.querySelectorAll('.card.feeding').length === 2);
  const tm = await P.evaluate(() => ({ timers: [...document.querySelectorAll('.card [data-t]')].map(e => Math.round(e.getBoundingClientRect().bottom)), tabs: Math.round(document.querySelector('nav.tabs').getBoundingClientRect().top) }));
  ok(tm.timers.length === 2 && tm.timers.every(b => b <= tm.tabs), 'both feeding: both timers in view above the tabs: ' + JSON.stringify(tm));
  await rpc('tf_put_feed', { p: { ...lb2, end: Date.now() } });

  // 5. Summary: one table with a column for each twin
  await open(P, '#summary');
  await P.waitForSelector('table.cmp');
  const heads = await P.$$eval('.cmp thead th', els => els.map(e => e.textContent.trim()));
  const rows = await P.$$eval('.cmp tbody tr', els => els.map(e => [...e.children].map(c => c.textContent.trim())));
  ok(heads.join(',') === 'Ana,Ben', 'Summary has a column for each twin: ' + heads.join(','));
  ok(['Feeds', 'Feeding time', 'Longest gap', 'Average gap'].every(k => rows.some(r => r[0] === k && r.length === 3)), 'with a row each for feeds, feeding time and gaps: ' + JSON.stringify(rows.map(r => r[0])));
  ok(await P.$$eval('.tiles:not(.two), .panel[style*="--c"]', els => els.length) === 0, 'and no panel of tiles per twin to scroll between');

  // 6. iPad: the cards side by side; the notes wrap, their label beside the first row
  const I = (await mk({ width: 820, height: 1180 }, 'iPad', { hasTouch: true })).page;
  await open(I);
  await I.waitForSelector('.card.feeding .notes');
  const ip = await I.evaluate(() => {
    const cards = [...document.querySelectorAll('.card')].map(c => c.getBoundingClientRect()), n = document.querySelector('.card.feeding .notes');
    const lab = document.querySelector('.card.feeding .opts>.gl.sm').getBoundingClientRect(), chip = n.querySelector('.chip').getBoundingClientRect();
    return { side: Math.round(cards[0].top) === Math.round(cards[1].top), wraps: n.scrollWidth <= n.clientWidth, label: Math.round(lab.top + lab.height / 2), chip: Math.round(chip.top + chip.height / 2) };
  });
  ok(ip.side && ip.wraps && Math.abs(ip.label - ip.chip) <= 1, 'iPad: cards side by side, notes wrap, “Note” lines up with the first row: ' + JSON.stringify(ip));

  // 7. by night each baby's dot uses the lighter colour of its pair
  const N = (await mk({ width: 820, height: 1180 }, 'dark', { colorScheme: 'dark' })).page;
  await open(N);
  await N.waitForSelector('[data-p="a"]');
  const dot = await N.$eval('[data-p="a"]', p => getComputedStyle(p.closest('.card').querySelector('.dot')).backgroundColor);
  ok(dot === 'rgb(139, 134, 254)', 'dark mode: Ana’s dot is the light violet: ' + dot);

  // 8. the top bar on a narrow phone, offline with a change waiting and Undo showing: nothing runs into anything
  const { ctx: nc, page: T } = await mk({ width: 360, height: 780 }, 'narrow phone', PHONE);
  await open(T);
  await T.waitForSelector('#sync.ok');
  let bar = await barCheck(T);
  ok(!bar.clash && bar.name && bar.quiet, 'synced: the name shows, the status is a quiet dot: ' + JSON.stringify(bar));
  await T.tap('#sync');
  ok(/Synced/.test(await T.textContent('#toast')), 'a tap on the dot says what it means: ' + await T.textContent('#toast'));
  await nc.setOffline(true);
  await T.tap('.card [data-a="stop"]');
  // Stop asks to check the times; Undo shows once they look right
  await T.tap('#sheet [data-a="dok"]');
  ok(await until(async () => /Offline · 1 to send/.test(await T.textContent('#sync')) && !(await barCheck(T)).quiet, 30000), 'offline: the bar says so, in words');
  await T.waitForSelector('#undoBtn:not([hidden])', { timeout: 20000 });
  bar = await barCheck(T);
  ok(!bar.clash && !bar.name, 'offline with Undo on a 360px phone: the name gives way and nothing overlaps: ' + JSON.stringify(bar));
  await nc.setOffline(false);
  ok(await until(async () => !!(await T.$('#sync.ok')), 30000), 'back online, synced');

  // 8b. fed together on the 375 phone: one card with one Stop, all of it in view, and the time check's buttons in reach
  const { ctx: dc, page: J } = await mk({ width: 375, height: 812 }, 'together', PHONE);
  await open(J);
  await J.waitForSelector('[data-a="both"]');
  await J.tap('[data-a="both"]');
  await J.waitForSelector('.card.duo');
  const inView = () => J.evaluate(() => { const c = document.querySelector('.card.duo').getBoundingClientRect(); return { cards: document.querySelectorAll('.card').length, top: Math.round(c.top), bottom: Math.round(c.bottom), tabs: Math.round(document.querySelector('nav.tabs').getBoundingClientRect().top) }; });
  let du = await inView();
  ok(du.cards === 1 && du.top >= 0 && du.bottom <= du.tabs, 'fed together: one card for both, all of it in view above the tabs: ' + JSON.stringify(du));
  await J.tap('.card.duo [data-a="tmilk"][data-v="bm"]');
  await J.waitForSelector('.card.duo .mls');
  const dml = await J.$$eval('.card.duo .mls [data-a="tml"]', els => els.map(e => { const b = e.getBoundingClientRect(); return [Math.round(b.top), +b.width.toFixed(1)]; }));
  ok(new Set(dml.map(b => b[0])).size === 1 && dml.every(b => b[1] >= 44), 'a bottle for both: the six amounts fit on one row, each at least 44px wide: ' + JSON.stringify(dml));
  du = await inView();
  ok(du.bottom <= du.tabs, 'and the card is still all in view: ' + JSON.stringify(du));
  const dn = await J.$eval('.card.duo .notes', e => ({ h: e.clientHeight, sw: e.scrollWidth, cw: e.clientWidth }));
  ok(dn.sw > dn.cw && dn.h < 60, 'its notes are one row that scrolls sideways: ' + JSON.stringify(dn));
  await J.tap('.card.duo [data-a="stopBoth"]');
  await J.waitForSelector('#sheet [data-a="dok"]');
  const ck = await J.evaluate(() => { const b = document.querySelector('#sheet [data-a="dok"]').getBoundingClientRect(); return { pinned: !!document.querySelector('#sheet .sh-foot [data-a="dok"]'), top: Math.round(b.top), bottom: Math.round(b.bottom), vh: innerHeight }; });
  ok(ck.pinned && ck.top >= 0 && ck.bottom <= ck.vh, 'Stop asks to check the times, with Looks right pinned in reach: ' + JSON.stringify(ck));
  await J.tap('#sheet [data-a="dok"]');
  await J.waitForSelector('#sheet', { state: 'hidden' });
  await dc.close();

  // 9. naming the twins: no tabs, settings or status before there are twins to show
  await sql('delete from feeds'); await sql('delete from babies');
  const F = (await mk({ width: 375, height: 812 }, 'first run', PHONE)).page;
  await open(F);
  await F.waitForSelector('#su-a');
  ok(await F.isHidden('nav.tabs') && await F.isHidden('#optBtn') && await F.isHidden('#sync'), 'naming screen: no tabs, settings or sync status');
  ok(await F.getAttribute('[data-a="setup"]', 'class') === 'go brand', 'Start tracking is the same kind of button as Start a new feed log');
  await F.fill('#su-a', 'Ana'); await F.fill('#su-b', 'Ben');
  await F.tap('[data-a="setup"]');
  await F.waitForSelector('.card [data-a="start"]');
  ok(await F.isVisible('nav.tabs') && await F.isVisible('#optBtn'), 'after naming, the tabs and settings appear');

  ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
  await browser.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
