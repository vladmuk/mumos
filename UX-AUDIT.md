# Twin feeds: UI/UX and product review, December 2026

A review of every screen for how it looks and how it works at 3am, and of the product as a whole: what it does for two parents of newborn twins, and what is missing. It covers the code on the `claude/ux-audit` branch. The changes below are made and tested. The product ideas at the end are for you to decide.

## Since the review

- **Start both is the main button on Now,** first and biggest, with the sides or bottles it will use underneath, for example "Ana left, Ben right". Each twin's own Start is smaller, outlined in that twin's colour, for feeding one on their own. When one twin is already feeding, the other keeps the big Start. Both cards still fit above the tabs on a 375px phone.
- **No dark or night mode.** You said it isn't needed, so the app is light only, even on a phone set to dark. Mentions of night below describe the app as it was reviewed.
- The line under each Start is now full white, so it stays readable on every twin colour, orange included.
- **Three tabs instead of four.** Timeline and History are one tab, History: the last 24 hours as a picture on top, then every feed by day, each with a chevron to show it opens. A tap on a feed in the picture opens it to change. Summary is now Health, the hub for numbers: the day's feeding with the twins side by side, a new Fed together row (it replaces the In sync panel), then the weights, with room for more. "See or change these feeds" goes from Health to that day in History. Old links to Summary and Timeline open the new tabs. The checks below describe the four tabs as they were.
- **Long names fit, and Health is simpler to read.** In History's picture each twin's name has its own line above their feeds, so a longer name no longer runs into them, and the choice of twin is one switch with Add beside the picture's heading. On Now a long name never breaks inside a word. Health has three choices instead of fourteen days: Today, Yesterday and This week. Each twin has a card in their colour, with their feeds as small bars coloured by kind, or for the week how many a day and a bar for each day. The weights have the same cards, with the change since last time, about how much a day, a marker on each latest weighing, and each change in the table. Checked with long names on a 375px phone, a Pixel and an iPad, and in `tests/layout.cjs`.
- **Longest at night, and how fast they are growing.** Health has a row for each twin's longest stretch between feeds at night, between 7pm and 7am, with when it was, for example 23:30 to 3:40. Today shows last night, and This week names the night. A gap of more than 12 hours is left out, as it is a gap in the log. Each weight card says about how many grams a day and whether that is up or down on the time before, for example "About 38 g a day, up from 31 last time", in grams a day so weighings 6 and 8 days apart compare fairly. On a phone the two weight cards sit one under the other, so each line fits.
- **A smaller sheet after Stop.** Four things: when it started and when it ended, each with − and + (5 minutes on the clock a tap, and holding keeps going; how long it was is under the start), the feed type, and for a bottle the amount, with − and + (10 ml a tap). A bottle always starts at 80 ml, as you asked. So a late Start or a forgotten Stop is put right here, with no trip to History, and + straight after − puts it back. Fed together, one start moves both; twins who started apart have one each; twins stopped together end together; and each twin has their own amount. The six amount buttons are gone from the feeding cards, and the edit sheet uses the same − and +. With long names, "Ana left, Ben right" goes on two lines instead of running off the card.

## How it was checked

- Every screen and state, 15 in all: welcome, naming the twins, before the first feed, one twin feeding, both feeding, the message after Stop, editing a feed, adding a past feed, Timeline, History, Summary, adding weights, Settings and offline.
- On a 375px phone, a Pixel (412px), an iPad (820px) and a desktop, by day and at night, with three days of realistic feeds for twins.
- axe accessibility rules (WCAG 2.2 AA and best practice) on all of them: no problems, before or after. Each screen is ready in about a tenth of a second.
- Measured in the browser, not by eye: what is on screen on each phone, where Save lands in a sheet, and whether anything in the top bar touches.

## What changed

| | Finding | What changed |
| --- | --- | --- |
| High | On a phone, while one twin fed, the other was out of sight. "Finish setting up" sat at the top and the feeding card was 492px tall, so on a 375 × 812 phone the waiting twin's card started at 928px, below the screen. With both feeding, the two timers were never on screen together. | The twins come first and setting up waits underneath. The feeding card is 335px: labels sit beside their buttons, the notes are one row that scrolls sideways on phones, and "Started earlier? −5 min" is now "−5 min" next to the start time. While one twin feeds, all of the other twin's card is in view on a 375 × 812 phone and on a Pixel. With both feeding, both timers are. |
| Medium | In Add a feed and Edit feed, Save was below the screen on a phone, and so was any error. | Save, Delete and any error stay in a bar at the bottom of the sheet. |
| Medium | Summary had a panel of tiles per twin, one under the other, so comparing them meant scrolling up and down. "Average interval" and "Longest gap" used two words for the same measure. | One table with a column per twin, and "Average gap". The split between breast and bottle shows under Feeds, only on days with more than one kind. The page is a quarter shorter. |
| Medium | On a 375px phone the name at the top ran into the sync status when Undo showed or when offline. | The status is a dot, green when both phones match. Words appear only when offline, and a tap on the dot says what it means. When the bar is full, the name gives way to the logo. Checked at 360, 375 and 412px. |
| Low | Before the first feed, each card said "no feeds" three times. | The card is the name, "No feeds yet" and Start feed. |
| Low | "Last breast side: Right" repeated the line above it and the side suggested on the Start button. | Shown only when a bottle came after the last breast feed, when it helps. |
| Low | The naming screen showed the tabs, settings and sync status before there were twins, and its button was black, unlike "Start a new feed log". | Hidden until the twins are named. "Start tracking" matches the welcome screen. |
| Low | Copy: a footnote on Now repeated Settings, Timeline said "tap a block" twice, "In sync?" ended in brackets, and the night mode choices wrapped onto two lines. | Removed, said once, shortened. Night mode is Auto, Always or Never, with the hours in the description. |
| Low | iPad: the waiting twin's card stretched to the height of the feeding one, leaving an empty glass panel. | Each card is its own height. |
| Low | At night the babies' dots and rings kept their day colours, so a violet dot nearly vanished. | They use the lighter colour of each pair, as the weight chart does. |
| Process | Nothing checked the layout, so a later change could push a twin off the screen again. | `tests/layout.cjs` measures all of the above on a 375px phone, a Pixel, a 360px phone and an iPad, in every `npm test`. |

## Checked and fine

- One tap starts or stops a feed, with the side to use next on the button. Start both, then one card and one Stop while they feed together.
- Undo for 5 minutes, and Change on the message after Stop, for the length or the amount.
- Every button is at least 44px on a 375px phone, and − and + are 48px.
- Contrast passes by day and at night, with fallbacks for phones without blur, and for reduced transparency and reduced motion.

## The product

### What it does well

1. **Who's next, and when.** A ring per baby, the time since the last feed, when the next is due, and reminders on both phones, even locked.
2. **A feed in one tap, one-handed, at night.** Big Start and Stop, the side to use next, quick notes, and the amount with − and + when it ends.
3. **Two parents, two phones.** The family link or a passkey, a sync every 10 seconds, and changes kept while offline.
4. **Mistakes are easy to fix.** Undo, Change, Edit, and adding a feed you forgot.
5. **Something to show the midwife or health visitor.** The day's numbers side by side, weights with a chart, and a CSV of everything.

### Gaps to decide (not built)

In order of how much they would help:

1. **The last 7 days.** Summary shows one day at a time. A small chart of feeds and bottle milk per day for each twin would show whether things are settling.
2. **Vitamin D, or any daily medicine.** In the UK, breastfed babies are advised a daily vitamin D supplement. A tick per twin per day means neither parent gives it twice.
3. **Pumping.** When and how much was expressed, if one of you pumps.
4. **A reminder a little early,** for example 10 minutes before a feed is due, set on each phone.

Left out on purpose:

- **Nappies.** You decided there is no need to track them.
- **Sleep.** It would make the main screen busier for little gain.

### Small trade-offs to watch

- On phones, "Edit…" is at the end of the notes row, so you scroll the row to reach it. It opens the full editor during a feed. If you use it often, it can move up beside "−5 min".
- "−5 min" lost the words "Started earlier?" to save room. Screen readers still say them. If it isn't clear, they can come back on the iPad, where there is room.
