// Regression: the "Name the twins" form must keep what was typed and picked
// while background syncs (every 10 s) re-render the page.
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://127.0.0.1:8797';
const KEY = 'fk0123456789abcdef0123456789abcdef012345';
const sql = q => fetch(BASE + '/__sql', { method: 'POST', body: q }).then(r => r.json());
let fails = 0;
const ok = (b, m) => { console.log((b ? 'PASS ' : 'FAIL ') + m); if (!b) fails++; };
(async () => {
  await sql('delete from feeds'); await sql('delete from babies');
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(String(e)));
  await p.goto(BASE + '/?join=' + KEY);
  await p.waitForSelector('#su-a', { timeout: 15000 });
  // type the first name and stay in the field through a background sync
  await p.fill('#su-a', 'Ana');
  await p.waitForTimeout(11500);
  // leave the field by tapping a colour for the second twin
  await p.tap('[data-sc="b"] .swatch[data-v="#c0396e"]');
  await p.waitForTimeout(400);
  ok(await p.inputValue('#su-a') === 'Ana', 'first name kept after leaving the field (got "' + await p.inputValue('#su-a') + '")');
  ok(await p.getAttribute('[data-sc="b"] .swatch[data-v="#c0396e"]', 'aria-pressed') === 'true', 'colour choice kept');
  // second name and birth date, then sit idle (nothing focused) through another sync
  await p.fill('#su-b', 'Ben');
  await p.fill('#su-born', '2026-12-01');
  await p.tap('h1');
  await p.evaluate(() => document.activeElement && document.activeElement.blur());
  await p.waitForTimeout(11500);
  const vals = [await p.inputValue('#su-a'), await p.inputValue('#su-b'), await p.inputValue('#su-born')];
  ok(vals.join('|') === 'Ana|Ben|2026-12-01', 'names and birth date kept while idle through a sync (got ' + vals.join('|') + ')');
  ok(await p.getAttribute('[data-sc="b"] .swatch[data-v="#c0396e"]', 'aria-pressed') === 'true', 'colour still chosen after the idle sync');
  await p.tap('[data-a="setup"]');
  await p.waitForSelector('.card .name', { timeout: 15000 });
  let rows = [];
  for (let i = 0; i < 40 && rows.length < 2; i++) { rows = await sql("select id, name, color, born from babies order by id"); if (rows.length < 2) await p.waitForTimeout(250); }
  ok(rows.length === 2 && rows[0].name === 'Ana' && rows[1].name === 'Ben', 'saved names: ' + rows.map(r => r.name).join(', '));
  ok(rows.length === 2 && rows[1].color === '#c0396e' && rows[0].born === '2026-12-01' && rows[1].born === '2026-12-01', 'saved colour and birth date: ' + JSON.stringify(rows.map(r => [r.color, r.born])));
  const names = await p.$$eval('.card .name', els => els.map(e => e.textContent));
  ok(names.join(',') === 'Ana,Ben', 'home shows the twins: ' + names.join(','));
  // renaming in Settings (how twins already saved as Twin A / Twin B get their names)
  await p.tap('#optBtn');
  await p.waitForSelector('input[data-in="name"][data-b="a"]', { timeout: 10000 });
  await p.fill('input[data-in="name"][data-b="a"]', 'Anna');
  await p.waitForTimeout(11500);
  await p.evaluate(() => document.activeElement && document.activeElement.blur()); // leave the field, as tapping elsewhere does
  await p.waitForTimeout(600);
  ok(await p.inputValue('input[data-in="name"][data-b="a"]') === 'Anna', 'Settings: new name stays after a sync and leaving the field');
  await p.fill('input[data-in="born"][data-b="b"]', '2026-12-02');
  await p.waitForTimeout(11500);
  ok(await p.inputValue('input[data-in="born"][data-b="b"]') === '2026-12-02', 'Settings: new birth date stays after a sync');
  let r2 = [];
  for (let i = 0; i < 40; i++) { r2 = await sql("select id, name, born from babies order by id"); if (r2[0] && r2[0].name === 'Anna' && r2[1].born === '2026-12-02') break; await p.waitForTimeout(250); }
  ok(r2[0] && r2[0].name === 'Anna' && r2[1].born === '2026-12-02', 'Settings: saved to the database: ' + JSON.stringify(r2));
  // the join screen keeps a pasted family link while the page redraws
  const c2 = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const p2 = await c2.newPage(); p2.on('pageerror', e => errs.push(String(e)));
  await p2.goto(BASE + '/');
  await p2.waitForSelector('#joinIn', { timeout: 15000 });
  await p2.fill('#joinIn', BASE + '/?join=' + KEY);
  await p2.waitForTimeout(11500);
  await p2.evaluate(() => document.activeElement && document.activeElement.blur());
  await p2.waitForTimeout(11500);
  ok(await p2.inputValue('#joinIn') === BASE + '/?join=' + KEY, 'join screen keeps the pasted link');
  await p2.tap('[data-a="join"]');
  await p2.waitForSelector('.card .name', { timeout: 15000 });
  ok(true, 'joined with the pasted link');
  await c2.close();
  ok(!errs.length, 'no page errors ' + errs.join(' | '));
  await b.close();
  console.log(fails ? fails + ' FAILED' : 'ALL PASSED');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log('CRASH ' + (e && e.stack || e)); process.exit(2); });
