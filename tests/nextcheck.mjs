import pg from 'pg';
const c = new pg.Client({ connectionString: process.env.NEXTCHECK_DB || 'postgres://postgres@127.0.0.1:54329/tf4' });
await c.connect();
const M = 60000;
let fails = 0;
const ok = (b, m) => { console.log((b ? 'PASS ' : 'FAIL ') + m); if (!b) fails++; };
const fam = (await c.query('select id from families')).rows[0].id;
async function setup(feeds, snooze = null, sent = []) {
  const N = Date.now();
  await c.query('delete from feeds'); await c.query('delete from reminders_sent');
  await c.query('update babies set snooze_until = $1, interval_min = 180', [snooze == null ? null : N + snooze]);
  for (const [i, f] of feeds.entries()) await c.query("insert into feeds(family_id,id,baby,start_ms,end_ms,kind,side) values ($1,$2,$3,$4,$5,'breast','L')", [fam, 'x' + i, f.baby, N + f.start, f.end == null ? null : N + f.end]);
  for (const s of sent) await c.query('insert into reminders_sent(family_id,baby,kind,ref_ms) values ($1,$2,$3,$4)', [fam, s.baby, s.kind, N + s.at]);
  const r = (await c.query('select public.tf_next_check() r')).rows[0].r;
  return { next: r.next == null ? null : Math.round((Number(r.next) - N) / M), hot: r.hot };
}
let r;
r = await setup([{ baby: 'a', start: -60 * M, end: -40 * M }]);
ok(r.next === 120 && r.hot === false, 'fed an hour ago: next check at the due time (+120 min), not hot ' + JSON.stringify(r));
r = await setup([{ baby: 'a', start: -185 * M, end: -165 * M }], null, [{ baby: 'a', kind: 'due', at: -5 * M }]);
ok(r.next === 25 && r.hot === true, 'due reminder sent: next is the overdue one (+25), hot ' + JSON.stringify(r));
r = await setup([{ baby: 'a', start: -185 * M, end: -165 * M }], 10 * M, [{ baby: 'a', kind: 'due', at: -5 * M }]);
ok(r.next === 10 && r.hot === true, 'snoozed: next is the end of the snooze (+10) ' + JSON.stringify(r));
r = await setup([{ baby: 'a', start: -10 * M, end: null }]);
ok(r.next === null && r.hot === false, 'feed running: nothing pending ' + JSON.stringify(r));
r = await setup([{ baby: 'a', start: -215 * M, end: -200 * M }], null, [{ baby: 'a', kind: 'due', at: -35 * M }, { baby: 'a', kind: 'over', at: -5 * M }]);
ok(r.next === null && r.hot === true, 'both sent, still not fed: no candidates, hot (checks each minute for a snooze) ' + JSON.stringify(r));
r = await setup([{ baby: 'a', start: -25 * 60 * M, end: -24.5 * 60 * M }]);
ok(r.next === null && r.hot === false, 'last feed over a day ago: left alone ' + JSON.stringify(r));
r = await setup([{ baby: 'a', start: -200 * M, end: -190 * M }]);
ok(r.next === -20 && r.hot === true, 'due 20 min ago, not yet sent (missed run): look at once ' + JSON.stringify(r));
r = await setup([{ baby: 'a', start: -200 * M, end: -190 * M }], 40 * M, [{ baby: 'a', kind: 'due', at: -20 * M }]);
ok(r.next === 40 && r.hot === true, 'snoozed past the overdue time: single overdue reminder at snooze end (+40) ' + JSON.stringify(r));
r = await setup([{ baby: 'a', start: -60 * M, end: -40 * M }, { baby: 'b', start: -150 * M, end: -130 * M }]);
ok(r.next === 30 && r.hot === false, 'two babies: earliest due wins (+30) ' + JSON.stringify(r));
// cross-check with the claim function: a snooze that ends after the overdue time
// gives exactly one overdue reminder when it ends, and then nothing is pending
r = await setup([{ baby: 'a', start: -235 * M, end: -225 * M }], -1000, [{ baby: 'a', kind: 'due', at: -55 * M }]);
ok(r.next === 0 && r.hot === true, 'snooze just ended after the overdue time: look now ' + JSON.stringify(r));
const cl = (await c.query('select baby, kind from public.tf_claim_reminders()')).rows;
ok(cl.length === 1 && cl[0].kind === 'over', 'claim sends the overdue reminder ' + JSON.stringify(cl));
const after = (await c.query('select public.tf_next_check() r')).rows[0].r;
ok(after.next === null && after.hot === true, 'and then nothing is pending ' + JSON.stringify(after));
// a snooze that ends before the overdue time gives "time to feed" again, then the overdue one
r = await setup([{ baby: 'a', start: -195 * M, end: -185 * M }], -1000, [{ baby: 'a', kind: 'due', at: -15 * M }]);
const cl2 = (await c.query('select baby, kind from public.tf_claim_reminders()')).rows;
const after2 = (await c.query('select public.tf_next_check() r')).rows[0].r;
ok(cl2.length === 1 && cl2[0].kind === 'due' && Math.round((Number(after2.next) - Date.now()) / M) === 15, 'snooze ended before overdue: reminds again, overdue still due at +15 ' + JSON.stringify({ cl2, next: Math.round((Number(after2.next) - Date.now()) / M) }));
await c.query('delete from feeds'); await c.query('delete from reminders_sent'); await c.query('update babies set snooze_until = null');
await c.end();
console.log(fails ? fails + ' FAILED' : 'ALL PASSED');
process.exitCode = fails ? 1 : 0;
