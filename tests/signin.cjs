// Getting in and coming back: anyone can start a feed log, a passkey brings you back on a
// new or reset phone, signing out sticks, and deleting a feed log removes it everywhere.
// Passkeys need a real domain name, so this suite uses http://localhost, and Chromium's
// virtual authenticator stands in for Face ID or a fingerprint.
const { chromium } = require('playwright');
const PORT = process.env.PORT || 8790;
const BASE = `http://localhost:${PORT}`;
const sql = q => fetch(`http://127.0.0.1:${PORT}/__sql`, { method: 'POST', body: q }).then(r => r.json());
const post = (path, body, headers = {}) => fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
  .then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
let fails = 0;
const ok = (b, m) => { console.log((b ? 'PASS ' : 'FAIL ') + m); if (!b) fails++; };
const until = async (fn, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await fn()) return true; } catch (e) { /* not yet */ } await new Promise(r => setTimeout(r, 200)); } return false; };

(async () => {
  const b = await chromium.launch();
  const errs = [];
  // A phone with its own storage and its own authenticator (its own Face ID).
  const phone = async name => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, locale: 'en-GB', timezoneId: 'Europe/London' });
    const p = await ctx.newPage();
    p.on('pageerror', e => errs.push(name + ': ' + e));
    p.on('dialog', d => { p.lastDialog = d.message(); d.accept(); });
    const cdp = await ctx.newCDPSession(p);
    await cdp.send('WebAuthn.enable', { enableUI: false });
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
      protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true,
      isUserVerified: true, automaticPresenceSimulation: true } });
    const creds = async () => (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials;
    const addCred = c => cdp.send('WebAuthn.addCredential', { authenticatorId, credential: c });
    const passkeyFetched = () => p.waitForResponse(r => r.url().endsWith('/api/passkey') && r.request().postData().includes('-options'), { timeout: 10000 }).catch(() => null);
    return { ctx, p, creds, addCred, passkeyFetched };
  };
  const text = async p => (await p.textContent('#view')).replace(/\s+/g, ' ');

  // Another family already uses this deployment (like the family made at deploy time).
  const other = await post('/api/rpc', { fn: 'tf_create_family', args: {} });
  ok(other.status === 200 && /^[a-f0-9]{40}$/.test(other.body), 'a feed log can be started through the API');

  // 1. A new visitor: the welcome screen offers both ways in
  const A = await phone('A');
  const fetched = A.passkeyFetched();
  await A.p.goto(BASE + '/');
  await A.p.waitForSelector('[data-a="create"]', { timeout: 10000 });
  ok(await A.p.isVisible('[data-a="signin"]') && await A.p.isVisible('#joinIn'), 'welcome: start, sign in with a passkey, or paste a link');
  ok(await A.p.isHidden('nav.tabs') && await A.p.isHidden('#optBtn'), 'welcome: no tabs or settings yet');
  ok(!!(await fetched.catch(() => null)), 'sign-in options fetched before the tap (Safari needs that)');
  await A.p.screenshot({ path: __dirname + '/shots/signin-1-welcome.png' });

  // 2. Start a new feed log and name the twins
  await A.p.click('[data-a="create"]');
  await A.p.waitForSelector('#su-a', { timeout: 10000 });
  await A.p.fill('#su-a', 'Ana'); await A.p.fill('#su-b', 'Ben');
  await A.p.click('[data-a="setup"]');
  await A.p.waitForSelector('.card [data-a="start"]', { timeout: 10000 });
  const key = await A.p.evaluate(() => localStorage.getItem('twinfeeds.key'));
  ok(/^[a-f0-9]{40}$/.test(key || '') && key !== other.body, 'a second family gets its own key');
  ok(await until(async () => (await sql(`select count(*)::int n from babies b join families f on f.id = b.family_id where f.key = '${key}'`))[0].n === 2), 'its twins are saved to it');
  const famCount = (await sql('select count(*)::int n from families'))[0].n;
  ok(famCount >= 2, 'many families in one database: ' + famCount);
  await A.p.click('.card [data-a="start"][data-b="a"]');
  ok(await until(async () => (await sql(`select count(*)::int n from feeds f join families m on m.id = f.family_id where m.key = '${other.body}'`))[0].n === 0
    && (await sql(`select count(*)::int n from feeds f join families m on m.id = f.family_id where m.key = '${key}'`))[0].n === 1), 'feeds stay in their own family');

  // 3. Save a passkey from the checklist
  await A.p.waitForSelector('.todo [data-a="pkadd"]', { timeout: 10000 });
  await A.p.waitForTimeout(1500); // the options arrive before the tap
  await A.p.click('.todo [data-a="pkadd"]');
  ok(await until(async () => (await sql(`select count(*)::int n from passkeys p join families f on f.id = p.family_id where f.key = '${key}'`))[0].n === 1), 'passkey saved for the family');
  ok(await until(async () => /Passkey saved/.test(await A.p.textContent('#toast'))), 'told it is saved');
  ok(await until(async () => !(await A.p.$('.todo [data-a="pkadd"]'))), 'checklist no longer asks for one');
  const credsA = await A.creds();
  ok(credsA.length === 1 && credsA[0].isResidentCredential, 'the phone holds one passkey, findable without a username');
  const pk = (await sql(`select p.id, p.transports from passkeys p join families f on f.id = p.family_id where f.key = '${key}'`))[0];
  ok(pk && pk.id === credsA[0].credentialId.replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'), 'the server keeps the same passkey id');
  // a second save on the same phone is caught
  await A.p.goto(BASE + '/#options');
  await A.p.waitForSelector('[data-a="signout"]', { timeout: 10000 });
  ok(/Passkey saved/.test(await text(A.p)), 'Settings shows the passkey is saved');
  await A.p.evaluate(() => localStorage.removeItem('twinfeeds.passkey'));
  await A.p.goto(BASE + '/#options');
  await A.p.waitForSelector('[data-a="pkadd"]', { timeout: 10000 });
  await A.p.waitForTimeout(1500);
  await A.p.click('[data-a="pkadd"]');
  ok(await until(async () => /already has a passkey/.test(await A.p.textContent('#toast'))), 'saving twice on one phone: "already has a passkey"');
  ok((await sql(`select count(*)::int n from passkeys p join families f on f.id = p.family_id where f.key = '${key}'`))[0].n === 1, 'still one passkey on the server');
  await A.p.screenshot({ path: __dirname + '/shots/signin-2-settings.png', fullPage: true });

  // 4. Sign out, then sign back in with the passkey
  await A.p.click('[data-a="signout"]');
  await A.p.waitForSelector('[data-a="create"]', { timeout: 10000 });
  ok(/passkey/.test(A.p.lastDialog || ''), 'sign out asks first: ' + A.p.lastDialog);
  ok(await A.p.evaluate(() => !localStorage.getItem('twinfeeds.key') && !localStorage.getItem('twinfeeds.cache')), 'signing out forgets the key and the copy of the log');
  ok(new URL(A.p.url()).search === '', 'the family link leaves the address bar');
  const again = A.passkeyFetched();
  await A.p.reload();
  await A.p.waitForSelector('[data-a="signin"]', { timeout: 10000 });
  await again.catch(() => null);
  await A.p.click('[data-a="signin"]');
  ok(await until(async () => (await A.p.$$('.card .name')).length === 2), 'signed back in with the passkey');
  ok(await A.p.evaluate(k => localStorage.getItem('twinfeeds.key') === k, key), 'same feed log as before');
  ok((await A.p.$$eval('.card .name', els => els.map(e => e.textContent))).join(',') === 'Ana,Ben', 'with the twins and their names');
  ok(await until(async () => (await sql(`select count(*)::int n from passkeys p join families f on f.id = p.family_id where f.key = '${key}' and p.used_at is not null`))[0].n === 1), 'the server notes the passkey was used');

  // 5. A new phone, where the passkey arrived through the password manager (as it is now,
  // with its signature count: a copy that fell behind would look like a cloned key)
  const D = await phone('D');
  await D.addCred((await A.creds())[0]);
  const dFetched = D.passkeyFetched();
  await D.p.goto(BASE + '/');
  await D.p.waitForSelector('[data-a="signin"]', { timeout: 10000 });
  await dFetched.catch(() => null);
  await D.p.click('[data-a="signin"]');
  const dIn = await until(async () => (await D.p.$$('.card .name')).length === 2);
  ok(dIn, 'new phone: in with the synced passkey' + (dIn ? '' : ' (shows: ' + (await text(D.p)).slice(0, 160) + ')'));
  ok(await D.p.evaluate(k => localStorage.getItem('twinfeeds.key') === k, key), 'new phone: same family key');
  ok(await until(async () => (await D.p.textContent('#sync')).includes('Synced')), 'new phone: syncing');

  // 6. Signed out, the Home Screen app still opens with its link: it asks, it doesn't walk in
  await A.p.goto(BASE + '/#options');
  await A.p.waitForSelector('[data-a="signout"]', { timeout: 10000 });
  await A.p.click('[data-a="signout"]');
  await A.p.waitForSelector('[data-a="create"]', { timeout: 10000 });
  await A.p.goto(BASE + '/?join=' + key);
  await A.p.waitForSelector('[data-a="rejoin"]', { timeout: 10000 });
  ok(/You signed out on this phone/.test(await text(A.p)) && !(await A.p.$('.card .name')), 'after signing out, the old link offers the log instead of opening it');
  await A.p.screenshot({ path: __dirname + '/shots/signin-3-signed-out.png' });
  await A.p.click('[data-a="rejoin"]');
  ok(await until(async () => (await A.p.$$('.card .name')).length === 2), 'one tap opens it again');
  const C = await phone('C');
  await C.p.goto(BASE + '/?join=' + key);
  ok(await until(async () => (await C.p.$$('.card .name')).length === 2), 'the family link still opens straight in on a phone that never signed out');

  // 7. Delete the feed log: gone on every phone
  const fid = (await sql(`select id from families where key = '${key}'`))[0].id;
  await A.p.goto(BASE + '/#options');
  await A.p.waitForSelector('[data-a="delfam"]', { timeout: 10000 });
  await A.p.click('[data-a="delfam"]');
  await A.p.waitForSelector('[data-a="create"]', { timeout: 10000 });
  ok(/every phone/.test(A.p.lastDialog || ''), 'delete asks first: ' + A.p.lastDialog);
  ok(/deleted/.test(await A.p.textContent('#toast')), 'told it was deleted');
  ok((await sql(`select count(*)::int n from families where key = '${key}'`))[0].n === 0, 'family gone from the database');
  ok((await sql(`select (select count(*) from feeds where family_id = '${fid}')::int + (select count(*) from passkeys where family_id = '${fid}')::int + (select count(*) from babies where family_id = '${fid}')::int as n`))[0].n === 0, 'its babies, feeds and passkeys are gone too');
  ok((await sql(`select count(*)::int n from families where key = '${other.body}'`))[0].n === 1, 'the other family is untouched');
  await C.p.evaluate(() => window.dispatchEvent(new Event('online')));
  ok(await until(async () => /has been deleted/.test(await text(C.p)), 20000), 'the other phone is told on its next sync');
  ok(await C.p.isVisible('[data-a="create"]'), 'and can start a new log from there');
  const dAgain = D.passkeyFetched();
  await D.p.evaluate(() => localStorage.clear());
  await D.p.goto(BASE + '/');
  await D.p.waitForSelector('[data-a="signin"]', { timeout: 10000 });
  await dAgain.catch(() => null);
  await D.p.click('[data-a="signin"]');
  ok(await until(async () => /feed log has been deleted/.test(await text(D.p))), 'a passkey for a deleted log says so');

  // 8. The server turns away what it should
  const pkp = body => post('/api/passkey', body);
  ok((await pkp({ step: 'add-options', key: 'short' })).body.message === 'bad_key', 'add-options needs a well-formed key');
  ok((await pkp({ step: 'add-options', key: 'f'.repeat(40) })).body.message === 'bad_key', 'add-options needs a real key');
  ok((await pkp({ step: 'nope' })).status === 400, 'unknown step refused');
  ok((await pkp({ step: 'signin', response: { id: 'x' } })).body.message === 'invalid', 'malformed sign-in refused before the database');
  const fakeClient = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: 'A'.repeat(43), origin: BASE })).toString('base64url');
  ok((await pkp({ step: 'signin', response: { id: 'A'.repeat(43), response: { clientDataJSON: fakeClient } } })).body.message === 'expired', 'a challenge the server never gave out is refused');
  const so = await pkp({ step: 'signin-options' });
  ok(so.status === 200 && so.body.rpId === 'localhost' && so.body.challenge.length >= 43, 'sign-in options name the site: ' + so.body.rpId);
  const kOther = other.body;
  const ao = await pkp({ step: 'add-options', key: kOther });
  ok(ao.status === 200 && ao.body.rp.name === 'Twin feeds' && ao.body.authenticatorSelection.residentKey === 'required' && ao.body.attestation === 'none', 'add options: Twin feeds, findable passkey, no attestation');
  ok(!JSON.stringify(ao.body).includes(kOther), 'the options never contain the family key');
  // at most 20 new logs an hour from one address
  const addr = '203.0.113.' + (1 + Math.floor(Math.random() * 250)) + ', 10.0.0.1';
  let made = 0, last = null;
  for (let i = 0; i < 22; i++) { last = await post('/api/rpc', { fn: 'tf_create_family', args: {} }, { 'x-forwarded-for': addr }); if (last.status === 200) made++; else break; }
  ok(made === 20 && last.status === 400 && last.body.message === 'too_many', 'new logs from one address are limited: ' + made + ' then ' + (last.body && last.body.message));
  const elsewhere = await post('/api/rpc', { fn: 'tf_create_family', args: { p_ip: addr.split(',')[0] } }, { 'x-forwarded-for': '198.51.100.' + (1 + Math.floor(Math.random() * 250)) });
  ok(elsewhere.status === 200, 'another address can still start one, and a phone cannot pick its address');
  const signups = await sql("select count(*)::int n from signups where ip like '%203.0.113%'");
  ok(signups[0].n === 0, 'addresses are only kept as hashes');
  // the welcome screen with the limit reached explains itself
  const E = await phone('E');
  await E.p.route('**/api/rpc', r => r.request().postData().includes('tf_create_family')
    ? r.fulfill({ status: 400, contentType: 'application/json', body: '{"message":"too_many"}' }) : r.continue());
  await E.p.goto(BASE + '/');
  await E.p.waitForSelector('[data-a="create"]', { timeout: 10000 });
  await E.p.click('[data-a="create"]');
  ok(await until(async () => /Try again in an hour/.test(await E.p.textContent('#toast'))), 'limit reached: "Try again in an hour"');

  ok(errs.length === 0, 'no page errors ' + errs.join(' | '));
  await b.close();
  console.log(fails ? fails + ' FAILED' : 'ALL PASSED');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log('CRASH ' + (e && e.stack || e)); process.exit(2); });
