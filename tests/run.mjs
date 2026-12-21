// npm test: the whole app on this machine, against a real local Postgres.
//
//   TEST_PG=postgres://user:password@127.0.0.1:5432 npm test
//
// It makes throwaway databases on that server, a one-off certificate for the fake push
// service, and starts stand-ins for Vercel (tests/server.mjs) and for Neon's HTTP endpoint
// (tests/neonshim.mjs). Then it runs each suite in turn:
//   phones.cjs     two phones end to end: setup, sync, offline, reminders, snooze, push
//   nextcheck.mjs  when the reminders job next needs the database
//   edge.cjs       first visits, wrong input, no database, security headers
//   setupform.cjs  forms keep what was typed while syncs redraw the page
//   signin.cjs     anyone can start a log; passkeys, signing out and deleting (on localhost)
//   amounts.cjs    bottle amounts, changing how long a feed took, weekly weights and their chart
//   layout.cjs     how the screens fit on phones and the iPad: both twins in view, Save in reach, the top bar
// Uses ports 4444, 8790-8791, 8795-8798.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(HERE, '..');
const PG = (process.env.TEST_PG || 'postgres://postgres@127.0.0.1:54329').replace(/\/$/, '');
const KEY = 'fk0123456789abcdef0123456789abcdef012345';
const procs = [];
let failed = 0;

function step(name, cmd, args, env = {}) {
  console.log(`\n▶ ${name}`);
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ...env } });
  if (r.status !== 0) { failed++; console.log(`✗ ${name} failed`); }
  return r.status === 0;
}

async function main() {
  step('Checks', process.execPath, ['scripts/check.mjs']);
  step('Schema is built', process.execPath, ['scripts/build-schema.mjs', '--check']);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-feeds-test-'));
  const ssl = spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
    '-keyout', path.join(tmp, 'key.pem'), '-out', path.join(tmp, 'cert.pem'), '-days', '2',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'pipe' });
  if (ssl.status !== 0) throw new Error('openssl could not make a test certificate: ' + ssl.stderr);

  const admin = new pg.Client({ connectionString: `${PG}/postgres` });
  await admin.connect();
  for (const db of ['twinfeeds_test_main', 'twinfeeds_test_family']) {
    await admin.query(`drop database if exists ${db} with (force)`);
    await admin.query(`create database ${db}`);
  }
  await admin.end();

  // Servers run without the machine's NODE_OPTIONS, which can stop the test certificate being trusted.
  const env = { ...process.env, NODE_OPTIONS: '', TEST_PG: PG, CERT_DIR: tmp, NODE_EXTRA_CA_CERTS: path.join(tmp, 'cert.pem') };
  const start = (file, extra) => {
    const p = spawn(process.execPath, [path.join(HERE, file)], { cwd: ROOT, env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    p.stdout.on('data', d => { log += d; });
    p.stderr.on('data', d => { log += d; });
    p.on('exit', code => { if (code && !p.stopping) console.log(`${file} stopped (${code}):\n${log}`); });
    procs.push(p);
    return p;
  };
  start('neonshim.mjs', {});
  start('server.mjs', { PORT: '8790', DB: 'twinfeeds_test_main', NEON_SHIM: '1' });
  start('server.mjs', { PORT: '8797', DB: 'twinfeeds_test_family', FAMILY_KEY: KEY });
  start('server.mjs', { PORT: '8795', NO_CONFIG: '1' });

  // Wait for each server, and let the app create its tables before the suites look at them.
  for (const port of [8790, 8797, 8795]) {
    let up = false;
    for (let i = 0; i < 100 && !up; i++) {
      try { up = (await fetch(`http://127.0.0.1:${port}/api/config`)).status < 500; } catch { /* starting */ }
      if (!up) await new Promise(r => setTimeout(r, 200));
    }
    if (!up) throw new Error(`The test server on port ${port} did not start.`);
  }

  step('Two phones, end to end', process.execPath, ['tests/phones.cjs']);
  step('Next reminder check', process.execPath, ['tests/nextcheck.mjs'], { NEXTCHECK_DB: `${PG}/twinfeeds_test_main` });
  step('First visits and edge cases', process.execPath, ['tests/edge.cjs']);
  step('Forms keep what was typed', process.execPath, ['tests/setupform.cjs']);
  step('Starting a log and coming back', process.execPath, ['tests/signin.cjs']);
  step('Amounts, feed length and weights', process.execPath, ['tests/amounts.cjs']);
  step('How the screens fit', process.execPath, ['tests/layout.cjs']);
  fs.rmSync(tmp, { recursive: true, force: true });
}

main()
  .catch(e => { failed++; console.error('\n✗ ' + (e && e.stack || e)); })
  .finally(() => {
    for (const p of procs) { p.stopping = true; p.kill(); }
    console.log(failed ? `\n✗ ${failed} part(s) failed` : '\n✓ All tests passed');
    process.exit(failed ? 1 : 0);
  });
