// One-time setup of Twin feeds on Vercel:
//   - a Vercel project linked to the GitHub repo, so every push to main deploys,
//   - a Neon database from Vercel's Neon integration (sets DATABASE_URL),
//   - Vercel Cron calling /api/reminders every minute (vercel.json),
//   - CRON_SECRET and FAMILY_KEY, so the family link is known as soon as it is live.
//
//   VERCEL_TOKEN=... npm run setup
//
// VERCEL_TEAM is the team slug; it can be left out when the token has only one team.
// Optional: APP_NAME (Vercel project, default mumos), GITHUB_REPO (default vladmuk/mumos),
// GITHUB_BRANCH (default main).
// Safe to run again: it reuses what exists. Prints the family link, which opens the
// feed log on any phone, so treat it like a password.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = k => (process.env[k] || '').trim();
const TOKEN = env('VERCEL_TOKEN');
const APP = env('APP_NAME') || 'mumos';
const TEAM_IN = env('VERCEL_TEAM');
const REPO = env('GITHUB_REPO') || 'vladmuk/mumos';
const BRANCH = env('GITHUB_BRANCH') || 'main';
const STATE_FILE = path.join(ROOT, '.setup-state.json');
const state = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {};
const save = () => fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
const log = (...a) => console.log('•', ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

let TEAM = '', TEAM_SLUG = '';
async function api(method, p, body) {
  const url = (env('VERCEL_API_URL') || 'https://api.vercel.com') + p + (TEAM ? (p.includes('?') ? '&' : '?') + 'teamId=' + TEAM : '');
  for (let i = 0; ; i++) {
    let r;
    try {
      r = await fetch(url, {
        method,
        headers: { Authorization: 'Bearer ' + TOKEN, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      if (i < 3) { await sleep(2000 * (i + 1)); continue; }
      throw new Error(`${method} ${p.split('?')[0]}: ${(e && e.cause) || e}`);
    }
    const text = await r.text();
    let d = null;
    try { d = text ? JSON.parse(text) : null; } catch { d = text; }
    if ((r.status === 429 || r.status >= 500) && i < 3) { await sleep(3000 * (i + 1)); continue; }
    if (!r.ok) {
      const why = d && d.error ? `${d.error.code || ''} ${d.error.message || ''}`.trim() : String(text).slice(0, 300);
      const e = new Error(`${method} ${p.split('?')[0]} → ${r.status} ${why}`);
      e.status = r.status; e.data = d;
      throw e;
    }
    return d;
  }
}

async function team() {
  const { teams = [] } = await api('GET', '/v2/teams?limit=100');
  const t = TEAM_IN ? teams.find(x => x.slug === TEAM_IN) : teams.length === 1 ? teams[0] : null;
  const list = teams.map(x => x.slug).join(', ') || 'none';
  if (!t) throw new Error(TEAM_IN ? `This token has no Vercel team "${TEAM_IN}". Its teams: ${list}. Set VERCEL_TEAM to one of them.` : `Set VERCEL_TEAM to the team to use. This token's teams: ${list}.`);
  TEAM = t.id; TEAM_SLUG = t.slug;
  const full = await api('GET', `/v2/teams/${t.id}`);
  const plan = (full.billing && full.billing.plan) || 'unknown';
  log(`Vercel team ${t.slug}, ${plan} plan`);
  const vj = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const often = (vj.crons || []).some(c => !/^\d+$/.test(String(c.schedule).trim().split(/\s+/)[1] || ''));
  if (plan === 'hobby' && often) {
    throw new Error('This team is on the Hobby plan, where Vercel Cron may only run once a day, so the every-minute reminder job in vercel.json would fail the deploy. Nothing was changed.');
  }
  return plan;
}

async function project() {
  let p = null;
  try { p = await api('GET', `/v9/projects/${encodeURIComponent(APP)}`); } catch (e) { if (e.status !== 404) throw e; }
  if (!p) {
    try {
      p = await api('POST', '/v11/projects', { name: APP, framework: null, gitRepository: { type: 'github', repo: REPO } });
      log(`Created project ${APP}, linked to github.com/${REPO}`);
    } catch (e) {
      log(`Could not link github.com/${REPO} (${e.message}).`);
      log('Creating the project without Git. To have pushes deploy, link it later in Vercel: Project, Settings, Git.');
      p = await api('POST', '/v11/projects', { name: APP, framework: null });
    }
  } else {
    log(`Project ${APP} already exists${p.link ? `, linked to ${p.link.org || ''}/${p.link.repo || ''}` : ''}`);
  }
  await api('PATCH', `/v9/projects/${p.id}`, {
    framework: null, outputDirectory: 'public', buildCommand: null, installCommand: null, devCommand: null, rootDirectory: null,
  });
  return api('GET', `/v9/projects/${p.id}`);
}

const envList = async p => (await api('GET', `/v9/projects/${p.id}/env`)).envs || [];
const opts = v => (v['ui:options'] || v.uiOptions || v.enum || [])
  .filter(o => !(o && typeof o === 'object' && o.disabled === true))
  .map(o => (o && typeof o === 'object' ? o.value : o))
  .filter(o => o != null);

// Values for the Neon product's form: its defaults, London for the region (next to the
// app's functions in lhr1), and the first choice for anything else it requires.
function metadataFor(schema) {
  const props = (schema && schema.properties) || {};
  const required = new Set((schema && schema.required) || []);
  const out = {};
  for (const [k, v] of Object.entries(props)) {
    const o = opts(v);
    if (/region/i.test(k)) {
      const pick = o.find(x => /eu-west-2|lhr|london/i.test(String(x))) || o.find(x => /eu-/i.test(String(x)));
      if (pick != null) { out[k] = pick; continue; }
    }
    if (v.default !== undefined) out[k] = v.default;
    else if (required.has(k) && o.length) out[k] = o[0];
  }
  return out;
}

async function database(p) {
  if ((await envList(p)).some(e => e.key === 'DATABASE_URL' || e.key === 'POSTGRES_URL')) {
    log('Database already connected');
    return;
  }
  const confs = await api('GET', '/v1/integrations/configurations?view=account');
  const neon = (Array.isArray(confs) ? confs : []).find(c => /neon/i.test(c.slug || '') && !c.disabledAt && !c.deletedAt);
  if (!neon) {
    throw new Error(`The Neon integration is not installed on this Vercel team. In Vercel: Storage, Create Database, Neon, and connect it to the ${APP} project. Then run this again.`);
  }
  if (!state.store) {
    const { products = [] } = await api('GET', `/v1/integrations/configuration/${neon.id}/products`);
    const prod = products.find(x => /postgres/i.test(`${x.slug} ${x.name}`)) || products[0];
    if (!prod) throw new Error('The Neon integration offers no database product.');
    const metadata = metadataFor(prod.metadataSchema);
    let res;
    try {
      res = await api('POST', '/v1/storage/stores/integration/direct', {
        name: `${APP}-db`, integrationConfigurationId: neon.id, integrationProductIdOrSlug: prod.id, metadata,
      });
    } catch (e) {
      console.error('Neon form fields:', JSON.stringify(prod.metadataSchema && prod.metadataSchema.properties));
      throw e;
    }
    const s = res && res.store;
    if (!s) throw new Error('Vercel did not return the new database.');
    state.store = { id: s.id, ext: s.externalResourceId, config: neon.id, name: s.name };
    save();
    log(`Created Neon database ${s.name || `${APP}-db`}${metadata.region ? ` in ${metadata.region}` : ''}`);
  }
  const ids = [state.store.id, state.store.ext].filter(Boolean);
  let lastErr = null;
  for (let i = 0; i < 12; i++) {
    for (const rid of ids) {
      try {
        await api('POST', `/v1/integrations/installations/${state.store.config}/resources/${encodeURIComponent(rid)}/connections`, {
          projectId: p.id, envVarEnvironments: ['production', 'preview', 'development'],
        });
        log('Connected the database to the project');
        return;
      } catch (e) { lastErr = e; }
    }
    await sleep(5000); // a new database can take a few seconds to be ready
  }
  throw lastErr;
}

async function secrets(p) {
  const envs = await envList(p);
  const add = [];
  if (!envs.some(e => e.key === 'CRON_SECRET')) add.push({ key: 'CRON_SECRET', value: (state.cron ||= crypto.randomBytes(24).toString('hex')) });
  const fam = envs.find(e => e.key === 'FAMILY_KEY');
  if (!fam) add.push({ key: 'FAMILY_KEY', value: (state.family ||= crypto.randomBytes(20).toString('hex')) });
  save();
  if (add.length) {
    await api('POST', `/v10/projects/${p.id}/env?upsert=true`, add.map(x => ({ ...x, type: 'encrypted', target: ['production', 'preview'] })));
    log(`Set ${add.map(x => x.key).join(' and ')}`);
  }
  if (fam && !state.family) {
    const full = await api('GET', `/v1/projects/${p.id}/env/${fam.id}`);
    if (full && full.value) { state.family = full.value; save(); }
  }
  if (!state.family) throw new Error('Could not read FAMILY_KEY back from Vercel.');
}

function files() {
  const out = [];
  const add = rel => out.push({ file: rel, data: fs.readFileSync(path.join(ROOT, rel)).toString('base64'), encoding: 'base64' });
  for (const f of ['package.json', 'package-lock.json', 'vercel.json', 'scripts/check.mjs']) if (fs.existsSync(path.join(ROOT, f))) add(f);
  const walk = dir => {
    for (const ent of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue;
      const rel = `${dir}/${ent.name}`;
      if (ent.isDirectory()) walk(rel); else add(rel);
    }
  };
  walk('api'); walk('public');
  return out;
}

async function deploy(p) {
  const settings = { framework: null, outputDirectory: 'public', buildCommand: null, installCommand: null, devCommand: null };
  let d;
  if (p.link && p.link.type === 'github') {
    const gitSource = p.link.repoId
      ? { type: 'github', repoId: p.link.repoId, ref: BRANCH }
      : { type: 'github', org: REPO.split('/')[0], repo: REPO.split('/')[1], ref: BRANCH };
    d = await api('POST', '/v13/deployments?skipAutoDetectionConfirmation=1', { name: APP, project: p.id, target: 'production', gitSource, projectSettings: settings });
    log(`Deploying ${REPO}@${BRANCH} from GitHub`);
  } else {
    d = await api('POST', '/v13/deployments?skipAutoDetectionConfirmation=1', { name: APP, project: p.id, target: 'production', files: files(), projectSettings: settings });
    log('Deploying the files in this folder');
  }
  for (let i = 0; i < 120; i++) {
    const s = await api('GET', `/v13/deployments/${d.id}`);
    if (s.readyState === 'READY') { log('Deployment is ready'); return s; }
    if (s.readyState === 'ERROR' || s.readyState === 'CANCELED') {
      try {
        const ev = await api('GET', `/v3/deployments/${d.id}/events?limit=-1`);
        for (const e of (Array.isArray(ev) ? ev : []).slice(-40)) console.error('  ' + ((e.payload && e.payload.text) || e.text || '').slice(0, 300));
      } catch { /* no log */ }
      throw new Error(`Deployment ${s.readyState.toLowerCase()}: ${s.errorMessage || 'see the build log above'}`);
    }
    await sleep(5000);
  }
  throw new Error('The deployment is taking too long. Check it in the Vercel dashboard.');
}

async function main() {
  if (!TOKEN) throw new Error('Set VERCEL_TOKEN.');
  // The same checks Vercel runs as the build step, so a broken page never gets uploaded.
  if (spawnSync(process.execPath, [path.join(ROOT, 'scripts/check.mjs')], { stdio: 'inherit' }).status !== 0) {
    throw new Error('The checks failed, so nothing was deployed.');
  }
  const plan = await team();
  let p = await project();
  await database(p);
  await secrets(p);
  const dep = await deploy(p);
  p = await api('GET', `/v9/projects/${p.id}`);
  const { domains = [] } = await api('GET', `/v9/projects/${p.id}/domains`);
  const names = domains.filter(x => !x.redirect && !x.gitBranch && !x.customEnvironmentId).map(x => x.name);
  const host = names.find(n => !n.endsWith('.vercel.app'))
    || names.filter(n => n.endsWith('.vercel.app')).sort((a, b) => a.length - b.length)[0]
    || (dep.alias && dep.alias[0]) || dep.url;
  const crons = p.crons && p.crons.definitions ? p.crons.definitions.map(c => `${c.path} ${c.schedule}`) : [];
  const result = {
    url: `https://${host}`,
    familyLink: `https://${host}/?join=${state.family}`,
    project: APP, team: TEAM_SLUG, plan,
    git: p.link ? `${p.link.org || ''}/${p.link.repo || ''}` : null,
    crons,
  };
  console.log(`\n✓ Twin feeds is live: ${result.url}`);
  console.log(`  Family link for both phones (keep it private): ${result.familyLink}`);
  console.log(`  Reminders: ${crons.length ? crons.join(', ') : 'no cron registered yet'}`);
  console.log(`  ${result.git ? `Every push to ${BRANCH} on github.com/${result.git} deploys.` : 'Not linked to GitHub yet.'}`);
  console.log('RESULT ' + JSON.stringify(result));
}

main().catch(e => {
  console.error(`\n✗ ${e.message}`);
  console.error('Fix that and run the same command again. It picks up where it stopped.');
  process.exit(1);
});
