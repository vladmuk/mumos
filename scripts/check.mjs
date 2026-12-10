// Checks to run before shipping. Vercel runs this as the build step, so a failed check
// stops the deploy and the live app stays as it was.
//   - the page's scripts parse
//   - the Content Security Policy in vercel.json allows exactly the page's inline scripts
//     (a stale hash would leave the app blank on every phone)
//
//   node scripts/check.mjs          check
//   node scripts/check.mjs --fix    update the script hashes in vercel.json after editing the page
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const page = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
let failed = 0;
const fail = m => { console.error('✗ ' + m); failed++; };

if (/<script\b(?![^>]*\bsrc=)[^>]+>/i.test(page)) fail('The page has an inline <script> with attributes. Keep inline scripts as plain <script> so they are hashed.');
const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
scripts.forEach((s, i) => {
  try { new Function(s); } catch (e) { fail(`Page script ${i + 1} does not parse: ${e.message}`); }
});

const want = "script-src 'self' " + scripts
  .map(s => `'sha256-${crypto.createHash('sha256').update(s, 'utf8').digest('base64')}'`).join(' ');
const vjFile = path.join(ROOT, 'vercel.json');
const raw = fs.readFileSync(vjFile, 'utf8');
const have = (raw.match(/script-src [^;"]*/) || [''])[0];
if (!have) fail('vercel.json has no script-src in a Content-Security-Policy header.');
else if (have !== want) {
  if (process.argv.includes('--fix')) {
    fs.writeFileSync(vjFile, raw.replace(have, want));
    console.log('Updated the script hashes in vercel.json.');
  } else {
    fail("The Content Security Policy in vercel.json does not match the page's scripts. Run: npm run csp");
  }
}

if (failed) process.exit(1);
console.log('✓ Checks passed');
