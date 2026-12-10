# Twin feeds: 360 review, December 2026

A full review of the app and its setup against current best practice: security, reliability of the reminders, accessibility, performance, privacy, operations and code health. It covers the code on the `claude/audit-360` branch.

## How it was checked

- Read through the server (`api/`), the database (`db/schema.sql`), the app (`public/index.html`), the service worker and the Vercel setup.
- `npm audit`: no known vulnerabilities in any dependency.
- axe accessibility rules (WCAG 2.2 AA and best practice) on every screen: phone (375px) and desktop (1400px), day and night mode, including the naming, join and edit screens.
- Lighthouse, phone profile: Performance 98, Accessibility 100, Best Practices 100, SEO 100. The two remaining hints, text compression and unused script, come from the local test server and the single-file design; Vercel compresses responses itself.
- `npm test`: 103 checks across two simulated phones, the reminder timing rules, edge cases and forms, all run under the new security headers.

## Fixed

| | Finding | What changed |
| --- | --- | --- |
| High | Names typed on the "Name the twins" screen were wiped by the 10-second sync, so the twins were saved as Twin A and Twin B. Found by the parents. | The form is left alone while it is showing. Live in production since 9 December. Tests now cover the naming screen, renaming in Settings and the join screen. |
| Medium | No Content Security Policy, and the app could be framed by another site. | A strict policy: only the page's own two scripts (by hash) can run. No framing, no camera, microphone, location or payments. A check stops any deploy where the hashes no longer match the page. |
| Medium | Requests with junk family keys still reached the database, waking it and using free compute hours. | Malformed keys are turned away before the database. |
| Low | The reminders job also accepted its secret in the address, which can end up in logs, and compared it in a way that leaks timing. | Bearer header only, compared in constant time. |
| Low | A phone that was offline could get a backlog of old reminders when it came back. | Reminders share one push topic, so only the newest one is delivered. |
| Low | The main views had no top-level heading for screen readers. | Each view has one, named after its tab. |
| Process | The tests lived outside the repo, with no CI and no notes for the next person or Claude session. | `npm test`, a GitHub Actions workflow, `npm run check` as the Vercel build step, and `CLAUDE.md` with house rules. |

## Checked and fine

- **Escaping:** names and notes are escaped everywhere they are shown, including toasts and notifications.
- **Database access:** SQL uses parameters only. Phones can call only a fixed list of database functions. The schema rejects bad input (lengths, formats, ranges).
- **Secrets:** no secrets in the repo, and connection strings are scrubbed from logs. The family key is 160 bits of randomness, so it can't be guessed.
- **Reminders:** they are sent at high priority, so they arrive during Android's sleep mode. They expire after 30 minutes, so a late one never arrives hours afterwards. The app re-registers its push subscription every time it opens, and the server drops subscriptions the push service has retired.
- **Offline:** changes made offline are kept on the phone and sent later. The page loads network-first, so a fix reaches a phone the next time the app is opened.
- **Accessibility:** contrast, labels and touch-target sizes all pass, in day and night mode.

## Still open

1. **Deploy automatically from GitHub (needs you).** Everything in this review went live on 10 December 2026, deployed with `npm run setup`. Pushes to `main` still don't deploy by themselves, because Vercel's GitHub app isn't installed on the account that owns the repo. To turn that on, open the `mumos` project in Vercel, then Settings, Git, and connect `vladmuk/mumos`. Until then, run `npm run setup` in a session that has the Vercel token.
2. **Watch the free database hours (medium).** The every-minute reminders job keeps the database asleep by remembering in memory when it next needs to look. That relies on Vercel reusing a warm copy of the function, which it normally does. If it didn't, the database would never sleep and could run past Neon's 100 free compute hours mid-month. After a few days:
   - check Vercel's logs: `/api/reminders` should mostly answer `{"waiting": ...}`;
   - check the usage page in Neon.
   If it's climbing, keep the next-check time in a shared cache, or run the job every 5 minutes.
3. **Rare late reminder (low).** A reminder could arrive up to 30 minutes late when all of these happen together: the feed interval is shortened, or a feed is edited or deleted so the next one is due sooner, and Vercel happened to run two copies of the function. An overdue reminder is unaffected.
4. **Family link in logs (low).** The link carries the key in the address, so it appears in Vercel's request logs, which your Vercel team can see. That's fine for a family app. It could move into the part of the address after `#`, which is never sent to the server.
5. **One-handed reach (low, your call).** The view tabs sit at the top of the screen, which is a stretch one-handed on the Pixel. A bottom bar like VM OS's would be easier to reach.
6. **Backups (low).** Neon keeps a short restore window on the free plan. "Download CSV", under Export in Settings, is the simple extra backup, for example once a week.
7. **Passkey sign-in can be crowded out (low, added with sign-in).** Anyone can ask for a passkey sign-in challenge. If someone asked for 2,000 within 5 minutes, passkey sign-in would pause until they expire. The family link still works, and phones already in are unaffected. A limit per address, like the one on starting new feed logs, would close it.
