# Twin feeds

A feeding tracker for newborn twins, made for two tired parents and one free hand.

- **Start both** comes first and biggest, since twins mostly feed together. It shows the sides or bottles it will use, then gives one card with one timer and one Stop, each choice made once for both. "Different for each twin?" splits it into two cards
- A smaller **Start** on each twin's card for feeding one on their own, with a live timer, Stop, side or bottle type, quick notes and "−5 min" for a feed that started earlier. When one twin is already feeding, the other's Start is the big one
- **One small sheet after Stop:** when it started and when it ended, each with − and + to move it 5 minutes on the clock a tap (hold to keep going), and how long it was; the feed type; and for a bottle, − and + for the amount, 10 ml a tap. A bottle always starts at 80 ml. Then Done
- **Change how long a feed took** later: tap Change on the message, or next to the last feed on the card, then −5 or +5 min, or 5 to 45 min
- **Weights** for each baby, about once a week, in Health: a card for each twin with the latest weight, the change since last time, about how much a day and whether that is up or down on the time before, a chart, and a table with each change
- A dial per baby counting to the next feed, measured from the **start** of the last feed (default 3 h, 2–4 h per baby)
- **Reminders on both phones** when a feed is due and again at 30 minutes overdue, even with the phone locked, with **Snooze 15 min**
- Three tabs. **Now** for feeding. **Health** for the numbers: Today, Yesterday or This week, with a card for each twin (how many feeds, what they were, and for the week a bar for each day) and a table side by side (how many they had together, feeding time, longest and average gap, the longest stretch at night with its times, milk from bottles; the week as a day on average), then their weights, with room for more later. **History** for the record: the last 24 hours as a picture, then every feed by day. Tap any feed, in the picture or the list, to change or delete it. "See or change these feeds" in Health opens that day in History
- Undo for the last action, and a CSV export (feeds, amounts and weights)
- A frosted-glass look over a soft glow in the twins' colours, light only, the same on every phone. On phones the tabs sit at the bottom, in thumb reach.
- **Anyone can start a feed log** in one tap: no email, no password. Each family's log is its own.
- **Coming back** on a new or reset phone takes a **passkey** (Face ID, a fingerprint or the screen lock) or the family link. Sign out and delete are in Settings.
- Works offline and syncs when back online.

## How it runs

- **Vercel** hosts it. Every push to `main` on GitHub deploys to production.
- **Neon Postgres**, added through Vercel's Neon integration (it sets `DATABASE_URL`), holds the log. The app creates its own tables the first time it runs, and updates them when `db/schema.sql` changes.
- **Vercel Cron** calls `/api/reminders` every minute (see `vercel.json`). Every-minute cron jobs need the Pro plan.

Environment variables:

| Name | What |
| --- | --- |
| `DATABASE_URL` | Neon connection, set by the Neon integration |
| `CRON_SECRET` | Optional but recommended. Vercel Cron sends it, so no one else can run the reminders job |
| `FAMILY_KEY` | Optional. Makes one feed log with this key the first time the app runs, so its family link (`/?join=KEY`) works from the first visit. Anyone else can still start their own |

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
5. Open the app on your phone and tap **Start a new feed log**. Name the twins, then use **Share link** to send the family link to the other phone, and **Save passkey** so you can get back in on a new phone.

## On each phone

- **iPhone or iPad**: open the family link in Safari. Tap Share, then **Add to Home Screen**, and open Twin feeds from the Home Screen. Then tap the sliders icon, go to Reminders and tap **Turn on**.
- **Android (Pixel)**: open the family link in Chrome and tap **Install** (or the ⋮ menu, then Add to Home screen). Then tap the sliders icon, go to Reminders and tap **Turn on**.

Each phone turns reminders on for itself. **Send a test** checks that they arrive.

## Getting in and coming back

- **Starting:** the first screen offers **Start a new feed log**. There's no account: the log gets a long random key, and the phone keeps it.
- **The other parent:** opens the family link, from Settings under "The other parent's phone". An iPhone or iPad Home Screen app keeps the link, so it opens straight into the log.
- **A new or reset phone:** **Sign in with a passkey**, saved earlier from the checklist or Settings. Passkeys sync through iCloud Keychain or Google Password Manager, so they reach the same person's new phone. The family link works too.
- **Signing out** forgets the log on that phone and stops its reminders. A Home Screen app that still carries the link then asks before opening the log again.
- **Deleting** the feed log removes it from every phone and the database, for good.

## How it works

- `public/` holds the app: one HTML page plus a service worker. The service worker opens the app offline and shows the notifications. Each phone keeps its own copy of the log. Changes made offline wait on the phone and send when the connection is back. Phones check for changes every 10 seconds while the app is open, and at once when it is opened.
- `api/[fn].js` is the whole server, one Vercel function:
  - `rpc`: the phones' calls to the database functions, each needing the family key (except starting a new log)
  - `passkey`: saving a passkey for a feed log, and signing in with one (through `@simplewebauthn/server`)
  - `config`: whether the database is connected, and the public push key
  - `manifest`: the install manifest, which carries the family link so a Home Screen app opens straight into the log
  - `reminders`: run every minute; sends due and overdue notifications
  - `snooze`: the Snooze button on a notification
  - `test-push`: the Send a test button
- `db/schema.sql` creates the tables and functions. After changing it, run `npm run schema` to regenerate `api/_schema.js`. Anyone with the family link (the `join=` part) can see and log feeds, so only share it with family.
- Each family's log is reached only with its key. Signing in with a passkey gives the phone that key. Passkeys belong to the address the app is opened at (for example `mumos.vercel.app`), so moving the app to a new address means saving them again.
- A feed is due at the start of the last feed plus that baby's interval. There's a reminder then, and another at 30 minutes overdue. Snoozing moves the reminder 15 minutes later. Reminders stop if nothing has been logged for 24 hours.

## Checks and tests

- `npm run check`: the page's scripts parse, and the Content Security Policy in `vercel.json` matches them. Vercel runs it as the build step, so a deploy that would leave the app blank fails instead.
- `npm run csp`: updates those script hashes after you edit the page's scripts.
- `npm test`: runs the whole app on your machine against a local Postgres: two simulated phones (setup, sync, offline, reminders, snooze, push), the reminder timing rules, first visits and edge cases, forms surviving syncs, starting a log and coming back (passkeys through Chromium's virtual authenticator, signing out, deleting), and bottle amounts, changing a feed's length and weights. Run `npx playwright install chromium` once, then `TEST_PG=postgres://user:password@127.0.0.1:5432 npm test`.
- GitHub Actions runs `npm test` on every push (`.github/workflows/test.yml`).

## Security

- Every response carries a Content Security Policy (only the page's own scripts can run), and the app can't be shown inside another site. Camera, microphone, location and payments are switched off.
- Names and notes are escaped wherever they are shown. The server only runs a fixed list of database functions, with parameters, and turns away malformed family keys before they reach the database.
- The reminders job only accepts `CRON_SECRET` as a Bearer token (as Vercel Cron sends it), never in the address.
- Anyone can start a feed log, up to 20 an hour from one address and 500 an hour in all. Addresses are kept only as a salted hash, for a day. Logs never named are cleared after a week.
- Passkeys: the server keeps only each passkey's public key. Each sign-in uses a one-time challenge that expires after 5 minutes.
- See `AUDIT.md` for the latest review.

## Costs

Neon's free plan gives each project 100 compute-hours a month, and the database sleeps when it isn't used. The reminders job works out when the next reminder is due and leaves the database asleep until then, so the free plan is enough for a family or two. Phones check for changes every 10 seconds while the app is open, which keeps the database awake, so if many families use it, plan for Neon's paid plan. On Vercel, every-minute cron jobs need the Pro plan.
