// How the screens fit, on a 375px phone, a Pixel (412px) and an iPad, against the local server with a fixed family key:
// Start both first and biggest with both cards under it, both twins in view while one feeds, one card in view when they feed together, Save and Done always in reach
// in a sheet, a top bar that never runs into itself,
// the naming screen without tabs, three tabs (Now; Health with Today, Yesterday and This week; History with the last 24 hours on top), long names that fit, and a page that stays light.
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
// Start both, each card and its own Start, and the floating tabs.
const starts = pg => pg.evaluate(() => {
  const r = e => { const b = e.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), h: Math.round(b.height) }; };
  const both = document.querySelector('[data-a="both"]');
  return { both: both && { ...r(both), text: both.innerText.replace(/\s+/g, ' ').trim() }, cards: [...document.querySelectorAll('.cards > .card')].map(c => ({ ...r(c), start: r(c.querySelector('[data-a="start"]')) })), tabs: Math.round(document.querySelector('nav.tabs').getBoundingClientRect().top) };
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

  // 1. before the first feed: Start both first and biggest, then each card is the baby's name and a Start for that twin alone
  const P = (await mk({ width: 375, height: 812 }, 'phone', PHONE)).page;
  await open(P);
  await P.waitForSelector('.card [data-a="start"][data-b="b"]');
  const empty = await P.$$eval('.card', cs => cs.map(c => ({ dial: !!c.querySelector('.dial'), text: c.innerText.replace(/\s+/g, ' ').trim() })));
  ok(empty.length === 2 && empty.every(c => !c.dial && /^(Ana|Ben) No feeds yet Start \1 only$/.test(c.text)), 'before any feed, each card is a name and a Start for that twin alone: ' + JSON.stringify(empty));
  let st = await starts(P);
  ok(st.both && st.both.text === 'Start both Ana left, Ben right' && st.both.bottom <= st.cards[0].top && st.cards.every(c => c.start.h < st.both.h), 'Start both comes first, bigger than each twin’s own Start, with the sides it will use: ' + JSON.stringify(st));
  ok(await P.isVisible('.todo') && await P.evaluate(() => document.querySelector('.cards').compareDocumentPosition(document.querySelector('.todo')) === Node.DOCUMENT_POSITION_FOLLOWING), 'setting up comes after the twins’ cards');

  // 1b. fed together a while ago: Start both first, and both cards, rings and all, in view under it
  const t0 = Date.now();
  for (const [id, baby, side] of [['l1a', 'a', 'R'], ['l1b', 'b', 'L']]) await rpc('tf_put_feed', { p: { id, baby, start: t0 - 100 * 60000, end: t0 - 75 * 60000, kind: 'breast', side, tandem: 'l1' } });
  for (const [vp, name] of [[{ width: 375, height: 812 }, '375 phone'], [{ width: 412, height: 915 }, 'Pixel']]) {
    const { ctx, page: pg } = await mk(vp, name, PHONE);
    await open(pg);
    await pg.waitForSelector('.card .dial');
    st = await starts(pg);
    ok(st.both && st.both.text === 'Start both Ana left, Ben right' && st.both.bottom <= st.cards[0].top && st.cards.every(c => c.start.h < st.both.h), name + ': after a feed together, Start both is still first and biggest: ' + JSON.stringify(st));
    ok(st.cards.length === 2 && st.cards.every(c => c.top >= 0 && c.bottom <= st.tabs), name + ': and both twins’ cards are in view under it: ' + JSON.stringify(st));
    await ctx.close();
  }
  for (const id of ['l1a', 'l1b']) await rpc('tf_del_feed', { p_id: id });

  // 2. Ana feeding, Ben due: Ben's card stays in view above the tabs while Ana's is open, and his Start is the big one again
  const t = Date.now();
  await rpc('tf_put_feed', { p: { id: 'lb1', baby: 'b', start: t - 195 * 60000, end: t - 165 * 60000, kind: 'breast', side: 'R' } });
  await rpc('tf_put_feed', { p: { id: 'la1', baby: 'a', start: t - 18 * 60000, end: null, kind: 'breast', side: 'L' } });
  for (const [vp, name] of [[{ width: 375, height: 812 }, '375 phone'], [{ width: 412, height: 915 }, 'Pixel']]) {
    const pg = (await mk(vp, name, PHONE)).page;
    await open(pg);
    await pg.waitForSelector('.card [data-a="stop"]');
    let r = await benBox(pg);
    ok(r.card.top >= 0 && r.card.bottom <= r.tabs, name + ': while Ana feeds, all of Ben’s card is in view above the tabs: ' + JSON.stringify(r));
    if (name === '375 phone') {
      const solo = await pg.evaluate(() => ({ both: !!document.querySelector('[data-a="both"]'), ben: document.querySelector('.card [data-a="start"][data-b="b"]').className, text: document.querySelector('.card [data-a="start"][data-b="b"]').innerText.replace(/\s+/g, ' ') }));
      ok(!solo.both && solo.ben === 'go' && /^Start feed/.test(solo.text), 'with Ana feeding there is no Start both, and Ben’s own Start is the big one: ' + JSON.stringify(solo));
    }
    // a bottle: the same rows, and no amounts until it ends
    await pg.tap('[data-a="type"][data-k="bottle"][data-v="bm"]');
    await pg.waitForSelector('.card [data-a="type"][data-v="bm"][aria-pressed="true"]');
    r = await benBox(pg);
    // (the undo message after the tap sits in the top bar for a few seconds, so on the smaller phones it is Ben's ring that must stay in view)
    ok((name === 'Pixel' ? r.card.bottom <= r.tabs : r.dial.bottom <= r.tabs) && !(await pg.$('.card .stp')), name + ': with a bottle on Ana’s card, no amounts on it, and Ben’s ' + (name === 'Pixel' ? 'card' : 'ring') + ' is still in view: ' + JSON.stringify(r));
    if (name === '375 phone') {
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

  // 5. three tabs: Now, Health and History. A link from before, to Summary, opens Health.
  await open(P, '#summary');
  await P.waitForSelector('table.cmp');
  const tabs = await P.$$eval('nav.tabs a', els => els.map(e => e.textContent.trim() + (e.getAttribute('aria-current') === 'page' ? '*' : '')));
  ok(tabs.join(',') === 'Now,Health*,History' && /#health$/.test(P.url()), 'three tabs, Now, Health and History, and an old link to Summary opens Health: ' + tabs.join(',') + ' ' + P.url());
  // Health: Today, Yesterday or This week, a card for each twin with their feeds, then one table with a column for each twin
  const per = await P.$$eval('.seg[aria-label="Period"] button', els => els.map(e => e.textContent + (e.getAttribute('aria-pressed') === 'true' ? '*' : '')));
  ok(per.join(',') === 'Today*,Yesterday,This week' && await P.$eval('.seg[aria-label="Period"]', e => e.closest('.panel').querySelector('h2').textContent === 'Feeding') && await P.isVisible('.panel [data-a="wadd"]'), 'Feeding offers Today, Yesterday and This week, starting on today, and the weights have their own panel: ' + per.join(','));
  const cards = await P.$$eval('.twins .tw', els => els.map(e => e.innerText.replace(/\s+/g, ' ').trim()));
  ok(cards.length === 2 && /^Ana \d+ feeds? /.test(cards[0]) && /^Ben \d+ feeds? /.test(cards[1]), 'a card for each twin with how many feeds they had: ' + JSON.stringify(cards));
  const heads = await P.$$eval('.cmp thead th', els => els.map(e => e.textContent.trim()));
  const rows = await P.$$eval('.cmp tbody tr', els => els.map(e => [...e.children].map(c => c.textContent.trim())));
  ok(heads.join(',') === 'Ana,Ben', 'Health has a column for each twin: ' + heads.join(','));
  ok(['Fed together', 'Feeding time', 'Longest gap', 'Longest at night', 'Average gap'].every(k => rows.some(r => r[0] === k && r.length === 3)), 'with a row each for feeding together, feeding time, gaps and the longest at night: ' + JSON.stringify(rows.map(r => r[0])));
  ok(await P.$$eval('.tiles:not(.two), .panel[style*="--c"]', els => els.length) === 0, 'and no panel of tiles per twin to scroll between');
  await P.focus('[data-a="hper"][data-v="week"]');
  await P.keyboard.press('Enter');
  await P.waitForSelector('.wkb');
  const wk = await P.evaluate(() => ({ cards: [...document.querySelectorAll('.twins .tw')].map(e => e.innerText.replace(/\s+/g, ' ').trim()), bars: [...document.querySelectorAll('.wkb')].map(e => e.querySelectorAll('.wbar').length).join(), cap: document.querySelector('.cmp caption').textContent, rows: [...document.querySelectorAll('.cmp tbody th')].map(e => e.textContent), focus: document.activeElement.dataset.v }));
  ok(wk.cards.length === 2 && wk.cards.every(c => / feeds? a day /.test(c) && / in 7 days$/.test(c)) && wk.bars === '7,7' && wk.cap === 'This week' && wk.rows.includes('Feeding a day'), 'This week: feeds a day for each twin, a bar for each of the 7 days, and the table as a day on average: ' + JSON.stringify(wk));
  ok(wk.focus === 'week', 'the keyboard stays on This week after it redraws: ' + wk.focus);
  await P.tap('[data-a="hper"][data-v="yesterday"]');
  ok(await until(async () => await P.textContent('.cmp caption') === 'Yesterday'), 'Yesterday shows yesterday');
  await P.tap('[data-a="hper"][data-v="today"]');
  await P.waitForSelector('[data-a="hper"][data-v="today"][aria-pressed="true"]');
  // "See or change these feeds" opens History at that day, every feed showing
  const sd = await P.getAttribute('[data-a="seeday"]', 'data-v');
  await P.tap('[data-a="seeday"]');
  await P.waitForSelector('#day-' + sd);
  const land = await P.evaluate(sd => { const r = document.getElementById('day-' + sd).getBoundingClientRect(); return { hash: location.hash, top: Math.round(r.top), bottom: Math.round(r.bottom), bar: Math.round(document.querySelector('.top').getBoundingClientRect().bottom), tabs: Math.round(document.querySelector('nav.tabs').getBoundingClientRect().top), all: document.querySelector('[data-a="hist"][data-v="all"]').getAttribute('aria-pressed') }; }, sd);
  ok(land.hash === '#history' && land.top >= land.bar && land.bottom <= land.tabs && land.all === 'true', 'See or change these feeds opens History with that day in view: ' + JSON.stringify(land));
  // History: the last 24 hours first, a row for each twin, and a tap on a feed there opens it to change
  const lanes = () => P.$$eval('#tl svg .nm', els => els.map(e => e.textContent).join(','));
  ok(await lanes() === 'Ana,Ben' && await P.evaluate(() => document.querySelector('#tl').compareDocumentPosition(document.querySelector('.hl')) === Node.DOCUMENT_POSITION_FOLLOWING), 'History starts with the last 24 hours, a row for each twin, then the feeds by day: ' + await lanes());
  ok(await P.$$eval('.hrow', els => els.length > 0 && els.every(e => getComputedStyle(e, '::after').content === '""')), 'each feed in the list has a chevron, to show it opens');
  await P.tap('#tl svg .hit[data-f="lb1"]');
  await P.waitForSelector('#sheet [data-a="ssave"]');
  ok(await P.textContent('#sheet [data-a="sb"][aria-pressed="true"]') === 'Ben', 'tapping Ben’s feed in the picture opens it, ready to change');
  await P.keyboard.press('Escape');
  await P.waitForSelector('#sheet', { state: 'hidden' });
  await P.tap('[data-a="hist"][data-v="a"]');
  ok(await until(async () => await lanes() === 'Ana'), 'choosing Ana shows only her row in the picture: ' + await lanes());
  await P.tap('[data-a="hist"][data-v="all"]');
  // long names: in History each name has a line of its own above the twin's feeds, no name breaks inside a word on Now,
  // and Health's period switch and the twins' choice in History stay on one line
  await rpc('tf_put_baby', { p: { id: 'a', name: 'Bartholomew' } }); await rpc('tf_put_baby', { p: { id: 'b', name: 'Maximilian' } });
  await open(P, '#history');
  await P.waitForSelector('#tl svg .nm');
  await until(async () => (await lanes()).startsWith('Barth'));
  const ln = await P.evaluate(() => {
    const s = document.querySelector('#tl svg'), r = e => e.getBoundingClientRect(), nm = [...s.querySelectorAll('.nm')], cnt = [...s.querySelectorAll('.cnt')], lane = [...s.querySelectorAll('.lane')];
    const who = document.querySelector('.seg.who'), add = document.querySelector('.tlp [data-a="add"]'), h2 = document.querySelector('.tlp h2');
    return { names: nm.map(e => e.textContent).join(','), clear: nm.every((e, i) => r(e).right <= r(cnt[i]).left - 4 && r(e).bottom <= r(lane[i]).top), inside: nm.every(e => r(e).left >= r(s).left), who: Math.round(r(who).height), add: !!add && r(add).top < r(h2).bottom && r(add).bottom > r(h2).top };
  });
  ok(ln.clear && ln.inside && ln.who <= 52 && ln.add, 'long names in History: each name sits clear of its row and the count, the twins’ choice is one line, and Add is by the heading: ' + JSON.stringify(ln));
  await open(P);
  await P.waitForSelector('.card .name');
  const nl = await P.$$eval('.card .name', els => els.map(e => { const g = document.createRange(); g.selectNodeContents(e); return e.textContent + ':' + new Set([...g.getClientRects()].map(b => Math.round(b.top))).size; }));
  ok(nl.join(',') === 'Bartholomew:1,Maximilian:1', 'long names on Now stay whole, each on one line: ' + nl.join(','));
  await open(P, '#health');
  await P.waitForSelector('.seg[aria-label="Period"]');
  const hl = await P.evaluate(() => ({ seg: Math.round(document.querySelector('.seg[aria-label="Period"]').getBoundingClientRect().height), spill: [...document.querySelectorAll('.twins .tw, .cmp th, .cmp td')].filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent.trim()) }));
  ok(hl.seg <= 52 && !hl.spill.length, 'long names in Health: the period switch is one line and nothing spills out of the cards or the table: ' + JSON.stringify(hl));
  for (const b of TWINS) await rpc('tf_put_baby', { p: b });
  // and a link from before, to Timeline, opens History
  await open(P, '#timeline');
  await P.waitForSelector('#tl svg .hit');
  ok(/#history$/.test(P.url()) && await P.getAttribute('nav.tabs a[data-v="history"]', 'aria-current') === 'page', 'an old link to Timeline opens History: ' + P.url());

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

  // 7. light only: a phone set to dark mode still gets the light page, each twin's own colour, and no night mode
  const N = (await mk({ width: 820, height: 1180 }, 'dark phone', { colorScheme: 'dark' })).page;
  await open(N);
  await N.waitForSelector('[data-p="a"]');
  const lt = await N.evaluate(() => ({ bg: getComputedStyle(document.body).backgroundColor, dot: getComputedStyle(document.querySelector('[data-p="a"]').closest('.card').querySelector('.dot')).backgroundColor, moon: !!document.querySelector('[data-a="night"]') }));
  ok(lt.bg === 'rgb(246, 242, 236)' && lt.dot === 'rgb(91, 71, 214)' && !lt.moon, 'a phone in dark mode gets the light page, Ana’s own violet and no night button: ' + JSON.stringify(lt));
  await open(N, '#options');
  await N.waitForSelector('[data-a="chime"]');
  ok(!/Night mode/.test(await N.textContent('main')), 'and Settings has no night mode');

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
  // Stop opens the sheet; Undo shows once it is done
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
  await J.waitForSelector('.card.duo [data-a="tmilk"][data-v="bm"][aria-pressed="true"]');
  du = await inView();
  ok(du.bottom <= du.tabs && !(await J.$('.card.duo .stp')), 'a bottle for both: no amounts until they finish, and the card is still all in view: ' + JSON.stringify(du));
  const dn = await J.$eval('.card.duo .notes', e => ({ h: e.clientHeight, sw: e.scrollWidth, cw: e.clientWidth }));
  ok(dn.sw > dn.cw && dn.h < 60, 'its notes are one row that scrolls sideways: ' + JSON.stringify(dn));
  await J.tap('.card.duo [data-a="stopBoth"]');
  await J.waitForSelector('#sheet [data-a="dok"]');
  const ck = await J.evaluate(() => { const b = document.querySelector('#sheet [data-a="dok"]').getBoundingClientRect(); return { pinned: !!document.querySelector('#sheet .sh-foot [data-a="dok"]'), top: Math.round(b.top), bottom: Math.round(b.bottom), vh: innerHeight }; });
  ok(ck.pinned && ck.top >= 0 && ck.bottom <= ck.vh, 'Stop opens the sheet, with Done pinned in reach: ' + JSON.stringify(ck));
  // the sheet for both: when they started and ended, the type, and an amount for each twin, all of it in view, each − value + on one line
  const sheetFit = (pg = J) => pg.evaluate(() => {
    const r = e => e.getBoundingClientRect(), si = document.querySelector('#sheet .sheet-in'), R = r(si);
    return { scrolls: si.scrollHeight > si.clientHeight + 1, rows: [...si.querySelectorAll('.stp')].map(e => Math.round(r(e).height)), amounts: [...si.querySelectorAll('[id^="dM"][id$="v"]')].map(e => e.textContent).join(','),
      out: [...si.querySelectorAll('.opts *')].filter(e => r(e).right > R.right - 8 || r(e).left < R.left).map(e => e.className || e.tagName).slice(0, 4),
      cut: [...si.querySelectorAll('.chip, .chip > span, .gl .nm1, .sv')].filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent).slice(0, 4) };
  });
  let sf = await sheetFit();
  ok(!sf.scrolls && sf.rows.length === 4 && sf.rows.every(h => h <= 52) && sf.amounts === '80 ml,80 ml' && !sf.out.length && !sf.cut.length, 'the sheet for both fits a 375 phone: four − and + rows on one line each (started, ended and an amount each), 80 ml for each twin: ' + JSON.stringify(sf));
  await J.tap('#sheet [data-a="dok"]');
  await J.waitForSelector('#sheet', { state: 'hidden' });
  // long names: on the card and on the sheet, "Bartholomew left, Maximilian right" goes on two lines rather than off the edge
  await rpc('tf_put_baby', { p: { id: 'a', name: 'Bartholomew' } }); await rpc('tf_put_baby', { p: { id: 'b', name: 'Maximilian' } });
  await open(J);
  await J.waitForSelector('[data-a="both"]');
  await J.tap('[data-a="both"]');
  await J.waitForSelector('.card.duo [data-a="tside"]');
  const duoFit = await J.evaluate(() => {
    const r = e => e.getBoundingClientRect(), c = document.querySelector('.card.duo'), C = r(c);
    return { out: [...c.querySelectorAll('[data-a="tside"]')].filter(e => r(e).right > C.right - 8).map(e => e.textContent), cut: [...c.querySelectorAll('[data-a="tside"], [data-a="tside"] > span')].filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent) };
  });
  ok(!duoFit.out.length && !duoFit.cut.length, 'long names on the card for both: each choice of sides stays inside the card, no name cut: ' + JSON.stringify(duoFit));
  await J.tap('.card.duo [data-a="stopBoth"]');
  await J.waitForSelector('#sheet [data-a="dok"]');
  sf = await sheetFit();
  ok(!sf.out.length && !sf.cut.length && sf.rows.every(h => h <= 52), 'long names on the sheet for both: nothing runs off it or is cut: ' + JSON.stringify(sf));
  await J.tap('#sheet [data-a="dok"]');
  // twins who started apart and stopped together: a start for each, by name, and still nothing runs off or is cut
  await sql('delete from feeds');
  const t9 = Date.now();
  await rpc('tf_put_feed', { p: { id: 'apart1', baby: 'a', start: t9 - 30 * 60000, end: null, kind: 'bottle', milk: 'bm' } });
  await rpc('tf_put_feed', { p: { id: 'apart2', baby: 'b', start: t9 - 12 * 60000, end: null, kind: 'bottle', milk: 'bm' } });
  const { ctx: ac, page: Ap } = await mk({ width: 375, height: 812 }, 'started apart', PHONE);
  await open(Ap);
  await Ap.waitForSelector('[data-a="stopBoth"]');
  await Ap.tap('[data-a="stopBoth"]');
  await Ap.waitForSelector('#sheet [data-a="dok"]');
  sf = await sheetFit(Ap);
  const labels = await Ap.$$eval('#sheet .opts.done > .gl', els => els.map(e => e.textContent));
  ok(labels.slice(0, 3).join(',') === 'Bartholomew,Maximilian,Ended' && sf.rows.length === 5 && sf.rows.every(h => h <= 52) && !sf.out.length && !sf.cut.length, 'started apart: a start for each twin by name, one end for both, then an amount each, and nothing runs off or is cut: ' + JSON.stringify({ labels, ...sf }));
  await ac.close();
  for (const b of TWINS) await rpc('tf_put_baby', { p: b });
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
