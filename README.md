# Twin feeds

A feeding tracker for newborn twins, made for two tired parents and one free hand.

- A big **Start feed** button per baby, with a live timer, Stop, side or bottle type, quick notes and "started earlier? −5 min"
- **Start both together** for tandem feeds (opposite sides)
- A dial per baby counting to the next feed, measured from the **start** of the last feed (default 3 h, 2–4 h per baby)
- **Reminders on both phones** when a feed is due and again at 30 minutes overdue, even with the phone locked, with **Snooze 15 min**
- A 24-hour timeline, daily summaries (feeds, feeding time, longest gap, average interval), and history by day with edit and delete
- Undo for the last action, dim night mode (automatic 8pm–7am), CSV export
- No accounts: one family link per phone. Works offline and syncs when back online.

## How it runs

- **Vercel** hosts it. Every push to `main` on GitHub deploys to production.
- **Neon Postgres**, added through Vercel's Neon integration (it sets `DATABASE_URL`), holds the log. The app creates its own tables the first time it runs, and updates them when `db/schema.sql` changes.
- **Vercel Cron** calls `/api/reminders` every minute (see `vercel.json`). Every-minute cron jobs need the Pro plan.

Environment variables:

| Name | What |
| --- | --- |
| `DATABASE_URL` | Neon connection, set by the Neon integration |
| `CRON_SECRET` | Optional but recommended. Vercel Cron sends it, so no one else can run the reminders job |
| `FAMILY_KEY` | Optional. Creates the family with this key, so the family link (`/?join=KEY`) works from the first visit |

The push keys for reminders are made by the app on first use and kept in the database. You can set `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` instead.

## Set it up with one command

With a Vercel token for the team that has the Neon integration installed:

```sh
npm install
VERCEL_TOKEN=... VERCEL_TEAM=your-team npm run setup
```

It creates the Vercel project `mumos` linked to this GitHub repo, adds a Neon database in London, sets `CRON_SECRET` and `FAMILY_KEY`, deploys, and prints the app's address and the **family link**. Run it again any time: it reuses what exists. `VERCEL_TEAM` can be left out when the token has only one team. Other options: `APP_NAME` (default `mumos`), `GITHUB_REPO` (default `vladmuk/mumos`).

## Or by hand in the Vercel dashboard

1. **Add New, Project**, and import `vladmuk/mumos`. Leave the settings as they are and deploy.
2. In the project, open **Storage**, then **Create Database**, choose **Neon**, and connect it to the project.
3. Optional: in **Settings, Environment Variables**, add `CRON_SECRET` (any long random text).
4. **Redeploy**, so the app picks up the database.
5. Open the app on your phone and tap **Set up the feed log**. Name the twins, then use **Share link** to send the family link to the other phone.

## On each phone

- **iPhone or iPad**: open the family link in Safari. Tap Share, then **Add to Home Screen**, and open Twin feeds from the Home Screen. Then tap the sliders icon, go to Reminders and tap **Turn on**.
- **Android (Pixel)**: open the family link in Chrome and tap **Install** (or the ⋮ menu, then Add to Home screen). Then tap the sliders icon, go to Reminders and tap **Turn on**.

Each phone turns reminders on for itself. **Send a test** checks that they arrive.

## How it works

- `public/` holds the app: one HTML page plus a service worker. The service worker opens the app offline and shows the notifications. Each phone keeps its own copy of the log. Changes made offline wait on the phone and send when the connection is back. Phones check for changes every 10 seconds while the app is open, and at once when it is opened.
- `api/[fn].js` is the whole server, one Vercel function:
  - `rpc`: the phones' calls to the database functions, each needing the family key
  - `config`: whether the database is connected, and the public push key
  - `manifest`: the install manifest, which carries the family link so a Home Screen app opens straight into the log
  - `reminders`: run every minute; sends due and overdue notifications
  - `snooze`: the Snooze button on a notification
  - `test-push`: the Send a test button
- `db/schema.sql` creates the tables and functions. After changing it, run `npm run schema` to regenerate `api/_schema.js`. Anyone with the family link (the `join=` part) can see and log feeds, so only share it with family.
- A feed is due at the start of the last feed plus that baby's interval. There's a reminder then, and another at 30 minutes overdue. Snoozing moves the reminder 15 minutes later. Reminders stop if nothing has been logged for 24 hours.

## Checks and tests

- `npm run check`: the page's scripts parse, and the Content Security Policy in `vercel.json` matches them. Vercel runs it as the build step, so a deploy that would leave the app blank fails instead.
- `npm run csp`: updates those script hashes after you edit the page's scripts.
- `npm test`: runs the whole app on your machine against a local Postgres: two simulated phones (setup, sync, offline, reminders, snooze, push), the reminder timing rules, first visits and edge cases, and forms surviving syncs. Run `npx playwright install chromium` once, then `TEST_PG=postgres://user:password@127.0.0.1:5432 npm test`.
- GitHub Actions runs `npm test` on every push (`.github/workflows/test.yml`).

## Security

- Every response carries a Content Security Policy (only the page's own scripts can run), and the app can't be shown inside another site. Camera, microphone, location and payments are switched off.
- Names and notes are escaped wherever they are shown. The server only runs a fixed list of database functions, with parameters, and turns away malformed family keys before they reach the database.
- The reminders job only accepts `CRON_SECRET` as a Bearer token (as Vercel Cron sends it), never in the address.
- See `AUDIT.md` for the latest review.

## Costs

Neon's free plan gives each project 100 compute-hours a month, and the database sleeps when it isn't used. The reminders job works out when the next reminder is due and leaves the database asleep until then, so the free plan is enough. On Vercel, every-minute cron jobs need the Pro plan.
