// Turns db/schema.sql into api/_schema.js: the statements one by one (so they can be run
// over Neon's HTTP driver, which takes one statement per query) and a version stamp.
// Run with `npm run schema` after editing db/schema.sql.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

// Split SQL on semicolons, keeping quoted text and $$-bodies whole and dropping comments.
export function split(sql) {
  const out = [];
  let cur = '', i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i], two = sql.slice(i, i + 2);
    if (two === '--') { const e = sql.indexOf('\n', i); i = e < 0 ? n : e; continue; }
    if (two === '/*') { const e = sql.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; cur += ' '; continue; }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n) { if (sql[j] === c) { if (sql[j + 1] === c) { j += 2; continue; } break; } j++; }
      cur += sql.slice(i, j + 1); i = j + 1; continue;
    }
    if (c === '$') {
      const m = /^\$[A-Za-z_]*\$/.exec(sql.slice(i, i + 64));
      if (m) {
        const e = sql.indexOf(m[0], i + m[0].length);
        const end = e < 0 ? n : e + m[0].length;
        cur += sql.slice(i, end); i = end; continue;
      }
    }
    if (c === ';') { if (cur.trim()) out.push(cur.trim()); cur = ''; i++; continue; }
    cur += c; i++;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.map(s => s.replace(/[ \t]+\n/g, '\n').replace(/\n{2,}/g, '\n'));
}

export function build(sql) {
  const statements = split(sql);
  const version = crypto.createHash('sha256').update(statements.join(';\n')).digest('hex').slice(0, 12);
  statements.push(`create or replace function public.tf_version() returns text language sql immutable as $$ select '${version}'::text $$`);
  return { version, statements };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = new URL('..', import.meta.url);
  const { version, statements } = build(fs.readFileSync(new URL('db/schema.sql', root), 'utf8'));
  const js = '// Generated from db/schema.sql by scripts/build-schema.mjs (npm run schema). Do not edit.\n' +
    `export const VERSION = ${JSON.stringify(version)};\n` +
    `export const STATEMENTS = [\n${statements.map(s => '  ' + JSON.stringify(s)).join(',\n')},\n];\n`;
  const file = new URL('api/_schema.js', root);
  if (process.argv.includes('--check')) {
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== js) {
      console.error('✗ api/_schema.js is out of date with db/schema.sql. Run: npm run schema');
      process.exit(1);
    }
    console.log(`✓ api/_schema.js matches db/schema.sql (version ${version})`);
  } else {
    fs.writeFileSync(file, js);
    console.log(`api/_schema.js: ${statements.length} statements, version ${version}`);
  }
}
