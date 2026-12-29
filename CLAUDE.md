# Twin feeds: notes for Claude

A feeding tracker for newborn twins, used by tired parents on iPads and Android phones, often one-handed in the middle of the night. Anyone can start a feed log; each family's log is reached with its key (from the family link, or from a passkey). Read README.md for the stack, setup and environment variables. This file covers how to work on it.

This repo is public. Never commit personal details (names, dates of birth, family links) or secrets.

## House rules

- **Never use em dashes**, in UI copy, notifications, commit messages or replies. Use a comma, a full stop or a new sentence.
- Copy is short, calm and plain English. Nothing to read at 3am that isn't needed.
- Every change must work on a phone (375px wide, touch) and on an iPad or desktop. Check both.
- The app is light only: no dark or night mode, even on a phone set to dark. The parents asked for that, so don't add one back.
- On a 375 × 812 phone, while one twin feeds, the other twin's card stays in view, and Save stays in reach in every sheet. `tests/layout.cjs` measures this; keep it passing rather than loosening it.
- Feeding together is the usual way: when neither twin is feeding, Start both is the first and biggest button on Now, and each card's own Start is the smaller one, for feeding one twin alone.
- Three tabs: Now for feeding, Health for the numbers and weights, History for the last 24 hours and every feed, each one a tap away from being changed. Something new to track gets a panel in Health, not a new tab. The parents asked for this, to keep it simple with room to grow.
- Health's feeding has three choices, Today, Yesterday and This week. The parents asked for just these, so don't add more days back.
- After Stop there is one small sheet: when it started and when it ended, each with − and + (5 minutes on the clock a tap, and holding keeps going), the feed type, and − and + for a bottle's amount, then Done. A bottle always starts at 80 ml and moves 10 ml a tap; the amount is set there, not on the feeding card. The parents asked for it this simple, so don't add more buttons back or make it start from the last amount.
- Names can be long. A twin's name never runs into anything and never breaks inside a word; `tests/layout.cjs` checks this with long names.
- Keep it simple. One obvious control beats settings and options.
- Never print secrets. Never commit `.env*` files or `.setup-state.json`.
- Commit messages say what changed for the parents, in one line.

## How the app is built

- `public/index.html` is the whole app: CSS and two inline scripts, no framework. `public/sw.js` opens it offline and shows the notifications.
- `api/[fn].js` is the whole server, one Vercel function. `api/_db.js` talks to Neon. `db/schema.sql` is the database; run `npm run schema` after changing it.
- Passkeys go through `/api/passkey` and `@simplewebauthn/server`. The phone fetches the passkey options before the tap (`pkPrefetch`), because Safari only opens the passkey prompt straight from a tap. Keep `navigator.credentials` calls first in the click handler.
- Phones sync every 10 seconds, and a sync redraws the view when something in it changed (`renderView` compares the new HTML with the last). Anything a parent is typing must survive a redraw: save it as they type, or leave a form alone while it is showing (see the naming screen in `renderView`).
- The look is glass, as in VM OS: frosted panels (`--glass`, `backdrop-filter`) over a glow in the twins' colours. Keep the fallbacks for phones without blur and for reduced transparency or more contrast. On phones the tabs float at the bottom.
- Charts follow the dataviz rules: lines 2px, markers with a ring, names at the line ends, and a table with the same numbers. Never colour alone: the first twin has circles, the second squares.

## Before pushing

- After editing the page's scripts, run `npm run csp`. The Content Security Policy in `vercel.json` lists their hashes, and a stale hash leaves the app blank. `npm run check` verifies it; Vercel runs that check as the build, so a bad deploy fails instead of going live.
- `npm test` must pass. It needs a local Postgres: `TEST_PG=postgres://user:password@127.0.0.1:5432 npm test`. CI runs it on every push. The test servers read `vercel.json` when they start, so restart them after `npm run csp`.

## Shipping

- Production is the Vercel project `mumos`. When it is linked to GitHub, every push to `main` deploys. Otherwise `VERCEL_TOKEN=... VERCEL_TEAM=<team> npm run setup` deploys this folder, after running the checks.
- There is no staging, and the parents rely on it at night, so check before shipping.
