# Kubbe

Kubbe is a mobile-first web app for roommates to share bathroom and laundry time and keep a cleaning rotation.

## Reference project: read, never copy

`../../kubbe-knut/kubbe` (absolute: `C:\dev\kubbe-knut\kubbe`) is an older app built with a friend. It is **reference only**.

- Never copy code, styles, or assets from it into this repo.
- It may be read for ideas and flows. Anything taken from it is rewritten from scratch here.
- This repo is public. The old app contains names, a home address, and fallback secrets. None of that may appear here.

## What the app is

- A user creates an account. One person creates a household and gets a join code. Roommates join with the code. Everything happens inside a household, and no data crosses households.
- The person who creates the household is its admin. Admins configure the rules; members book and do chores.

### MVP

1. **Shower booking.** The admin sets the slot length. A user cannot book two slots back to back, and there is a per-day cap (default 2 since the simulated test; it was 3). Both rules are admin settings. Laundry starts with two in a row allowed.
2. **Laundry booking.** Washer and dryer are separate bookable resources. The dryer is optional per household. Same rule engine as the shower, with its own settings.
3. **Cleaning schedule.** The admin adds rooms, how often each is cleaned, and a rough time estimate. Turns rotate between members.

### Later add-ons (per household, off by default, not in the MVP)

- Shared shopping list
- Dinner suggestions that roommates vote on, which generate a shopping list and assign who is responsible

## Stack

Approved 2026-11-15.

- Next.js 16 (App Router, Turbopack) with TypeScript, deployed on Vercel
- Tailwind CSS 4
- Neon Postgres, connected through the Vercel Marketplace integration. The app uses the pooled WebSocket driver so it can run real transactions.
- Drizzle ORM. Schema in `src/db/schema.ts`, SQL migrations in `drizzle/`.
- Better Auth (email and password for now), storing users and sessions in the same database. Config in `src/lib/auth.ts`.
- Zod for input validation
- Anthropic SDK (`@anthropic-ai/sdk`) for dinner help from Claude: ideas for a dinner, and what a dish needs. The model is Claude Sonnet 5.5 (`claude-sonnet-5-5`), the owner's choice. Optional: without `ANTHROPIC_API_KEY` the answers come from a built-in cookbook.
- `web-push` (and `@types/web-push`) for reminders on people's phones. It signs (VAPID) and encrypts the message; the request itself is an ordinary `fetch`. Chosen over hand-written crypto, which is easy to get subtly wrong and cannot be tested here against real push services. Optional: see Reminders.
- Vitest for unit tests (`src/**/*.test.ts`), Playwright for end-to-end tests (`e2e/`), driving the Edge that ships with Windows
- Animation is plain CSS so far. Motion is agreed for later if CSS is not enough; it is not installed.

Next.js 16 differs from older versions. Follow @AGENTS.md: read the matching guide in `node_modules/next/dist/docs/` before writing Next.js code.

## Commands

Package manager is npm. Keep this list current as scripts are added.

- Install: `npm install`
- Dev server: `npm run dev` (http://localhost:3000)
- Build: `npm run build`
- Lint: `npm run lint`
- Typecheck: `npm run typecheck`
- Regenerate the logo: `node design/logo/generate.mjs` (add `--preview` for PNGs, `--icons` for the app icons)
- Unit tests: `npm test`
- End-to-end tests: `npm run test:e2e` (starts the dev server if it is not running)
- After changing `src/db/schema.ts`: `npm run db:generate`, review the SQL in `drizzle/`, then `npm run db:migrate`
- Browse the database: `npm run db:studio`
- Fetch database settings from Vercel: `npx vercel env pull .env.local` (the CLI then appends `.env*` to `.gitignore`, which would hide `.env.example`: undo that with `git checkout -- .gitignore`)

## Environment

- `.env.local` is written by `vercel env pull` and holds the database settings. It is overwritten on every pull.
- `.env.development.local` and `.env.production.local` hold the local auth secret. They survive a pull.
- `.env.example` lists every variable the app needs, with empty values. `src/lib/env.ts` checks them at startup.
- `ANTHROPIC_API_KEY` is the one optional variable. The owner adds it himself with `npx vercel env add ANTHROPIC_API_KEY`; it is never pasted into chat or committed.
- Four more are optional and belong together: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (`mailto:` or `https:`) and `CRON_SECRET` (at least 16 characters). Without the three VAPID values nothing is offered under You and nothing is sent. Without `CRON_SECRET` the reminders route sends nothing. Their shape is checked in `src/lib/push/config.ts`, never at startup, so a typo switches reminders off and does not stop the app. Generate the keys with `npx web-push generate-vapid-keys`.
- To try reminders locally: put the four values in `.env.development.local`, restart the dev server, switch reminders on under You, then call the route by hand: `curl -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/cron/reminders`. `e2e/push.spec.ts` runs its second half when the keys are there.
- There is one database for local work, previews and production. End-to-end tests therefore run against it: they only create accounts ending in `@kubbe.test` and delete them afterwards. Move local work to its own Neon branch before real users arrive.

## Where things live

- `src/app`: screens. `(auth)` is sign in and sign up, `onboarding` is create or join, `onboarding/setup` is the first-time setup (five steps, then `onboarding/invite` with the link to share), `join/[code]` is the invite link. `(app)` holds the signed-in screens, which share the navigation. Its four tabs are `home` (the dashboard, with `home/changes` for everything that changed in the last 60 days), `calendar`, `settings` (shown as "Household", with `settings/rules` for the booking rules and `people/[id]` for a roommate) and `profile` (shown as "You"). The eight areas open from tiles on Home: `shower`, `laundry`, `cleaning`, `dinner` (and `dinner/[id]`), `shopping`, `expenses`, `happenings`, `board`.
- `src/lib/session.ts`: `requireUser()` and `requireHousehold()`. Every screen and action that touches household data starts with `requireHousehold()` and uses the household id it returns. It re-reads the membership from the database on every request.
- `src/lib/households.ts`, `src/lib/settings.ts`: creating, joining, listing, and what the Household screen changes. Database rules live here, not in the screens.
- `src/lib/setup.ts`: the first-time setup, pure. `setupDefaults` (what is filled in), `planSetup` (checks a filled-in setup and works out what it creates), `problemAtStep`. `createHousehold` in `households.ts` writes the plan.
- `src/lib/settings-schema.ts`, `src/lib/cleaning/schema.ts`: what a shower, a machine, a kind's rule, a household name and a room must look like. Pure, shared by the settings actions, the cleaning actions and the setup. A new check goes here, not into an action.
- `src/lib/booking`: `rules.ts` (pure rules), `service.ts` (database), `actions.ts` (server actions), `status.ts` ("Free until 07:30", and `describeRule`, the rule line as one sentence), `defaults.ts` (what a new household starts with), `changes.ts` (pure: which bookings a new slot length, new hours or a new time zone cancels or moves). `service.ts` also has `cancelBookingFor`, an admin cancelling someone else's slot.
- `src/lib/cleaning`: `rota.ts` (pure rota maths), `service.ts` (database). Turns are computed, never stored; only "done" and "taken over" are stored.
- `src/components/booking`: `BookingScreen` and `SlotList`, shared by shower and laundry. A new bookable thing should reuse them.
- `src/components/ui`: `Field`, `SubmitButton`, `FormError`, `ActionButton`, `SavableForm` (a Save button only once something changed; `sticky` keeps it in view on a long form), `QuickAddForm` (one box and a button, for adding to a list again and again), `Locked` (fields that cannot be changed while their form is being sent), `Remaining` (characters left), `UndoToast` with `offerUndo` and `sayInToast` (`undo-toast.tsx`: one toast at the bottom, mounted once in `(app)/layout.tsx`; a removal that can be put back offers "Undo" for 8 seconds; a refusal whose button has left the screen is said there), `Draft` (`draft.tsx`: keeps what is being typed in a form in sessionStorage, so a refresh or an expired session does not lose it; never passwords; forgotten on the sign-in screens through `ForgetDrafts`). Forms post to server actions and get errors back through `useActionState`.
- `src/components/money/split-fields.tsx`: `SplitFields`, "Evenly" or "An amount each", shared by expenses and what was paid for the shopping.
- `src/lib/extras.ts`, `src/lib/extras-guard.ts`: the eight areas a household switches on or off, shower, laundry and cleaning included (since 2026-11-19). Each area's screens and actions start with `requireExtra(key)`, which is `requireHousehold()` plus a check that the household has that area switched on. Home, the calendar and the navigation leave out what is switched off. Booking and cancelling are shared by Shower and Laundry, so they use `requireExtraOfKind`: the area comes from the kind of the resource as the database has it, never from the address a request was posted to.
- `src/lib/text.ts`: `cleanText` and the zod helper `line()`. `src/lib/safe-next.ts`: the allowlist for where sign-in may lead. `src/lib/leaving.ts`: `leavingFor` and `describeLeaving`, what a person leaves behind, shown before removing or leaving. `src/lib/shopping-rules.ts`: the shopping list's fixed numbers.
- `src/lib/dinner`: `plan.ts` (pure rules), `service.ts` (database), `ideas.ts` (Claude, falling back to `cookbook.ts`), `cookbook-nb.ts` (Norwegian names for the cookbook's dishes and ingredients).
- `src/lib/shopping.ts` (the list), `src/lib/expenses.ts` (expenses, repayments, their history, people who moved out), `src/lib/money.ts` (pure: split, debts pair by pair or simplified, repayment states), `src/lib/board.ts`, `src/lib/happenings.ts`, `src/lib/profile.ts`.
- `src/lib/notices.ts`: what happened to one person while they were not looking ("Kari made you an admin", "Kari called off dinner on Fri 12 Dec"). `tell(tx, …)` inside the change's own transaction (it only tells current members, and clears that reader's notices older than 60 days as it writes), `untell` (takes back what no longer holds), `listUnseen` and `countUnseen` (Home and the badge), `listRecent` (the full list, 40 a page), `markSeen`, the pure `describeNotice`, and `groupNotices` with `describeGroup` (with more than five unseen, the ones about the same topic become one line with a count). Home shows the unseen ones under "Since you last looked", `src/app/(app)/home/changes/page.tsx` lists the last 60 days, and the layout puts the unseen count on the Home tab. `src/components/notices/notice-row.tsx` draws one notice, shared by both. A new kind is a name in `NOTICE_KINDS`, a topic in `TOPIC_OF` and a sentence in `describeNotice`.
- `src/lib/dashboard.ts`: `buildToDos`, the pure function behind "Yours to do" on Home. A new part of the app that gives people something to do adds its lines there.
- `src/lib/areas.ts`: the eight areas, each with its name, address, drawing and colour. Anything that lists or colours areas reads from here.
- `src/components/area/area-header.tsx`: `AreaPage` and `AreaHeader`, the coloured band at the top of every area's screen; `TabHeader`, the same band in ink for Calendar, Household, the rules and You; `areaStyle`, the area's colour as CSS variables; and `BackLink`, the way back that every screen below a tab starts with.
- `src/components/app-nav.tsx`: the navigation, a bar at the bottom on a phone and a column on the left from `lg` up.
- `src/lib/calendar.ts` (pure: what each day holds, month sheets), `src/lib/calendar-service.ts` (loads a stretch of days), `src/components/calendar/agenda.tsx` (`AgendaItem`, and `AnswerButtons` for "I'm in" and "Can't").
- `src/components/avatar`: the drawn avatars, and `Person` and `Faces` for showing who something belongs to. `src/components/board/sticky.tsx`: a note on the whiteboard, with who and when, the red cross (`TakeDown`) and the thumbs-up (`ThumbsUp`) from `note-buttons.tsx`. `src/components/ui/strike.tsx`: `Struck`, the pen line through something done.
- `src/lib/i18n`: the two languages. `index.ts` (the translator, `m`), `nb.ts` (the Norwegian table), `server.ts` (`getT`, the cookie, the saved choice), `client.tsx` (`useT`, `LocaleProvider`), `actions.ts` (the switch), `keys.ts` (finds every text in the source, for the test). `src/components/language-switch.tsx` is the switch.
- `src/lib/push`: reminders. `due.ts` (pure: what is due for whom, when, and the sentence), `config.ts` (the keys, `CRON_SECRET`, `isPushEndpoint`), `send.ts` (one message to one push service), `service.ts` (subscriptions, and `runReminders`, which works out, claims and sends), `actions.ts` (the server actions behind the switch under You).
- `src/app/api/cron/reminders/route.ts`: the one route handler. `vercel.json` schedules it.
- `src/components/push`: `PushSwitch`, the "Reminders" section under You, and `SignOutButton`, which gives up that device's subscription before signing out.
- `public/sw.js`: the service worker. It shows a pushed reminder and opens the right screen when pressed. It caches nothing.
- `design/logo/generate.mjs`: source of the logo, the logo data file and the app icons.

## Rules that must hold

- **Tenancy.** Every query is scoped to the caller's household on the server. Never trust a household id sent by the client.
- **Booking rules live on the server.** Slot length, no back-to-back, and the daily cap are enforced in one module inside a transaction. The UI may mirror them for hints, but the server decides.
- **The daily cap and "two in a row" are per person across a kind.** With two showers, three slots a day means three in all, and a slot on one shower blocks the same time on the other. `bookSlot` locks on person, household and kind, and passes the person's bookings on the other ones of that kind as `ownElsewhere`.
- **The cap and "two in a row" are one rule per kind.** All showers share one, all washers one, all dryers one. The first one created of a kind holds it (`kindRule`, `withKindRule` in `rules.ts`); `setKindRule` writes it to every one of the kind, and `bookSlot` and the booking screen read it from the holder, never from the shower that was pressed. A new shower or machine comes under it.
- **A rule change says what it does to bookings before it is saved.** `updateResource`, `removeResource` and `setTimeZone` in `src/lib/settings.ts` work under `lockHousehold`. Upcoming bookings that are no longer a slot (off the new grid, outside the new hours, the wrong length, or in something switched off) are cancelled; ones that still fit stay; ones that have started are left alone. Lowering the cap cancels nothing. When anything would be cancelled or moved, nothing is saved until the admin has agreed to exactly that: the answer carries a `mark` of the bookings concerned, and the save goes through only with the same mark (the `Question` in `settings-forms.tsx`). Each returns the cancelled bookings (`CancelledBooking`), for telling people later.
- **A time zone change keeps the time on the clock.** It means the household was set up with the wrong zone. Upcoming bookings and happenings are re-anchored to the same day and time in the new zone (`reanchor`, `planZoneChange`); a booking that cannot be kept (no such time that day, already over, or on top of another) is cancelled and counted. Dinners and cleaning days are dates, so they stay anyway.
- **`bookSlot` shares the household lock** (`for share`) and reads the zone and the rules under it, so a booking is checked against the rules as they are now and none slips in while a change is cancelling the misfits.
- **No double booking.** The database rejects overlapping bookings for the same resource with a constraint, as the last line of defence. Two people pressing Book on one slot in the same instant can end as a deadlock in Postgres instead of a broken constraint; `bookSlot` answers "taken" to both.
- **Time.** Store timestamps in UTC. Each household has a time zone, and all slot maths happens in that zone.
- **Secrets.** Never commit `.env` files, keys, or tokens. No fallback secrets in code: a missing secret is a startup error. Only `.env.example` with empty values is committed.
- **A household is created by the setup, all at once.** Nothing exists until the last step: `setUpHouseholdAction` checks the whole form with `planSetup` and `createHousehold` writes it in one transaction. The browser checks each step with the same function, but the server decides. The setup asks no money rules and gives no roles, and it never runs for a household that exists: everything it asks is changed under Household afterwards. "None" of a kind still creates one, switched off.
- **Who lives where changes under a lock.** Joining, leaving, removing someone and changing a role each start with `lockHousehold(tx, id)` inside one transaction. Without it, two people pressing at once can both pass a check only one should (the last two admins both leaving).
- **Removing someone replaces the join code.** They know the old one.
- **Cleaning turns under way do not move.** Before anything that shifts the rotation (someone joins or leaves, a room is removed), call `pinCurrentTurns(tx, householdId, today)` in the same transaction. One exception: in a household's first 7 days (`GATHERING_DAYS`, `stillGathering`) someone joining pins only turns already done, so the first roommates share the first week's turns instead of the founder holding them all. Older households pin exactly as before.
- **A rota starts on the day the admin picks.** Until then its row has `startsOn` set: it says when it starts, has no buttons, and counts as nobody's turn on Home and in the headline. Changing the start day or the rhythm starts its turns over.
- **An action applies to what was on screen.** Cleaning actions carry the period the person was looking at and do nothing if a new one has started. Booking actions carry the exact slot start. Rule changes carry the mark of the bookings they were said to cancel, and removing a shower the number.
- **A missing roommate or dinner is a real 404.** Every screen streams, so a page that calls `notFound()` has already answered 200. `src/proxy.ts` checks `/people/:id` and `/dinner/:id` exist at all before the page renders. Whether it is in the reader's household is still the page's job. Never check a join code there: that would make codes guessable without the rate limit.
- **Guessable things are rate limited.** Sign-in, sign-up, join attempts and invite-link lookups go through `allowAttempt` in `src/lib/rate-limit.ts`. The limits are active in production only. Sign-in's tight limit counts the email together with the client address (`signInLimits`), so knowing someone's address is not enough to lock them out; a loose one per email and one per address stand behind it.
- **The client address comes from Vercel's own header.** `clientAddress()` reads `x-vercel-forwarded-for` (then `x-real-ip`, then `x-forwarded-for`) on Vercel only. Vercel documents that it overwrites `x-forwarded-for` "to prevent IP spoofing", and that the `x-vercel-` one stays right behind a proxy (https://vercel.com/docs/headers/request-headers). Off Vercel nothing vouches for these headers.
- **Redirects after signing in go through `safeNextPath`,** which accepts an invite link or one of the app's own screens from a fixed list in `src/lib/safe-next.ts`, with only the query values those screens read; the answer is rebuilt from checked parts. A new screen that should survive signing in is added to that list. Never redirect to a path taken from the URL any other way. `src/proxy.ts` passes the asked-for address on in the `x-kubbe-path` header and `requireUser` sends it through `signInPathFor`.
- **There is no public auth route.** All sign-in and sign-up goes through server actions, which validate and rate limit. Google sign-in will need `/api/auth` back: when adding it, also add name validation in the auth library's database hooks and database-backed rate limiting there.
- **There is exactly one route handler: `GET /api/cron/reminders`.** It is the only address called by a machine. It needs `Authorization: Bearer $CRON_SECRET` (Vercel Cron sends it), takes no other input and answers with counts only. No secret set: 200 `{push:"off"}`. A wrong or missing header: 401. A secret but no keys: 200 off. Keep it that way: no input but the header, nothing but counts out. Another route handler needs the same care as the auth route above.
- **A reminder goes out once.** `reminder_sent` has a row per person and key (`dinner:<id>:cook`, `clean:<areaId>:<period>:start`). The row is inserted before sending and only the run that inserted it sends. If no push service took the message and none said "gone", the row is removed so the next run tries again. Do not send a reminder any other way.
- **The server posts only to push services.** A subscription's endpoint comes from the browser, so `isPushEndpoint` allows only known hosts over https, on save and again on send. Without it anyone could make the server call an address of their choosing. Outside production `http://127.0.0.1` is also allowed, for the tests' stand-in push service.
- **Endpoints and keys are never logged.** Not in errors, not in counts. A failure says that it failed.
- **Reminders are optional.** No startup error, no missing-variable failure. `src/lib/push/config.ts` checks the shape and returns null, and everything else treats null as off. The public key reaches the browser as a prop from the You screen, not as a `NEXT_PUBLIC_` variable, so changing it needs no rebuild.
- **The shopping list follows the dinner.** Every change to a dinner, its dishes or ingredients ends with `syncShopping` in the same transaction. Do not insert or delete a dinner's shopping items anywhere else.
- **Nobody is in for a dinner until they say so.** Whoever plans one chooses whether they are in themselves; everyone else answers (`dinner_reply`). Cooking or cleaning up makes you in; saying no releases both.
- **Dinner ideas never send names.** `ideas.ts` gets a head count, the "I don't eat" texts, the allergies (also as texts) and dish names. What comes back is cut to size and shown; it is stored only when someone puts it to the vote. Asking is rate limited per person, per household and for the whole app, and `max_tokens` is kept low, because each answer costs money.
- **Paying back applies to what was on screen.** `addRepayment` (`src/lib/expenses.ts`) locks the household, works the debts out again and records the payment only while that much is still left between those two; what already waits to be confirmed is not left. Part of a debt is fine, more than is left is refused. Do not add a way to record a repayment that skips it.
- **A repayment is two-sided.** Recorded by the person owed, it counts at once. Recorded by anyone else, it is `pending` until the person owed confirms it, or `AUTO_CONFIRM_DAYS` (7) pass; they can also say it never arrived (`disputed`), and then it does not count. Only what `counting()` returns goes into debts. The state after 7 days is worked out on reading (`repaymentState`), never written by a job.
- **Debts are pair by pair** (`pairwiseDebts`), unless an admin switches on "Simplify debts" (`household.simplify_debts`), which nets across the flat with `settleUp`. Always go through `openDebts`.
- **Every change to the money ends in `recordMoneyEvent`,** in the same transaction: it writes the line of history (`expense_event`, never deleted or edited) and tells each roommate it affects with a notice. Anyone may enter an expense for anyone; who entered and who last changed it is kept and shown.
- **Someone who leaves keeps their name on their debts.** `removeMember` calls `rememberLeaver` before deleting the membership (`former_member`). Money screens name people through `listMoneyPeople`, and `leftBehind` shows the leaver their own open lines on the start screen, to read only.
- **Amounts are whole øre.** A split that does not divide gives the odd øre to whoever paid if they share the cost, otherwise to the sharer who joined first; the shares always add up to the amount.
- **Ticks and claims belong to whoever made them.** `setBought` and `setClaim` never overwrite another person's tick or claim, and `removeItem` takes something claimed or bought off the list only for whoever holds it, or an admin (`mayRemoveItem`).
- **A session ends when it is signed out.** `session.cookieCache` stays off in `src/lib/auth.ts`: with it on, a copied cookie kept working for minutes after "Sign out". Every request looks its session up; that lookup is the price. "Sign out everywhere" under You ends every session of the account.
- **A cleaning turn is its holder's.** Only whoever holds the turn marks it done; anyone else presses "I'll take it" first, which makes them the holder (two presses on purpose). A "done" is undone by whoever ticked it, the holder, or an admin. Nothing can be done to a rota that has not started. The rule is `turnRefusal` in `rota.ts`, checked in `changeTurn` with the room locked.
- **A dinner has someone in charge.** Calling it off, bringing it back, deciding the dish and opening the vote again are for whoever planned it (`dinner.plannedBy`) or an admin: `inChargeOfDinner`. A dinner nobody planned (a fixed dinner day) is in the hands of whoever cooks it. Who called it off is kept (`cancelledBy`) and shown.
- **Nobody's role changes silently.** Any admin can demote any other, the founder too (the owner's decision, 2026-12). `setMemberRole` tells the person with `tell` in the same transaction. Leaving or being removed deletes their notices for that household.
- **Whatever changes something of someone else's tells them.** Call `tell()` in the same transaction as the change. Never the actor. `data` holds the names and amounts the sentence needs, so it reads right after the thing is gone. A new kind needs a name in `NOTICE_KINDS`, a topic, a sentence in `describeNotice`, Norwegian and a unit test. Ordinary shared activity (someone booked their own shower, added milk to the list) is not told.
- **Reading the list marks nothing seen.** The browser fetches links ahead, so a write on load would mark things seen that nobody read. Only "Got it" does, with the ids or the moment the screen showed.
- **Someone who leaves is released.** `removeMember` calls `releaseDinnerDuties` (cooking, cleaning up, planning, claims on the list and on a dinner's ingredients, unpaid ticks, answers and votes for what is still to come), `forgetReplies` (happenings) and `releaseTasks` (their open to-dos become anyone's and the author is told), and deletes their cleaning takeovers. Debts stay. `leavingFor` must list whatever a new feature adds to this.
- **Text is cleaned before it is stored.** Every name, title and note goes through `cleanText` (or `line()` in a zod schema): direction overrides and control characters are removed, a text with nothing visible in it counts as empty. Zero-width joiners and variation selectors inside text stay, emoji need them.
- **An action that changed nothing says so.** Service functions return what happened ("ok", "gone", "not-yours", ...), and the action turns anything but "ok" into a sentence. Never return success for a row that was not there.
- **A dinner cannot be planned for a time that has passed,** and one that has started no longer asks for answers.
- **Only an admin cancels someone else's booking** (`cancelBookingForMember`), and the person is told with a notice.
- **Removing from the shopping list can be undone, by whoever removed it, for ten minutes.** `removeItem` moves the row to `removed_shopping_item`; `restoreItem` brings it back with the same id. Nothing else reads that table.
- **Server actions validate every argument,** including ones bound on the server such as a member id or a role. They arrive from the browser like any other input.
- **An account made from an invitation joins that household at once.** `signUp` does it, counted against the same join limits. The invitation screen is still what someone with an account sees.
- **Two roommates do not share a colour while a free one is left.** `setMemberColour` refuses it; joining hands out the first free colour and an avatar nobody there has.

## Design

Mobile first: design every screen for a phone, then widen.

Approved 2026-11-15, except the logo, which is still being drawn. Reworked 2026-11-18 after the owner found the app bland and hard to find his way in: every area has a colour now, and Home holds everything. Tokens live in `src/app/globals.css`.

**Colour means area.** Muted colours taken from painted wooden houses. Bright, saturated or neon colours were rejected as AI-looking; do not drift back to them. But colourless is wrong too: the owner asked for more colour, and for the extras to have colours and drawings like the rooms.

| Token | Hex | Use |
|---|---|---|
| `paper` | `#F5F4EF` | Background |
| `ink` | `#1E2A44` | Text and drawn lines (never pure black) |
| `ink-soft` | `#586072` | Secondary text |
| `fjord` | `#2E5270` | Shower |
| `ochre` | `#D2A24C` | Laundry |
| `spruce` | `#476B52` | Cleaning |
| `barn` | `#A6402F` | Happening right now, warnings |
| `salmon` | `#D4805C` | Dinner |
| `sage` | `#8DB07C` | Shopping |
| `heather` | `#A48BC9` | Expenses |
| `blush` | `#D97F98` | Happenings |
| `sky` | `#78AFCB` | Noticeboard |
| `note` | `#F1DF9A` | A note on the whiteboard |
| `todo` | `#C9E0EC` | A to-do on the whiteboard |

The five extras' colours were deepened on 2026-11-19: the test roommates found the first, paler set washed out. On `fjord` and `spruce` use `paper` for text and lines; on every other area colour use `ink`. Inside an area, panels use a wash of its colour (`bg-salmon/30`). The classes for each area come from `src/lib/areas.ts`.

**The main button of a screen wears the area's colour.** `areaStyle(area)` on the screen's `<main>` sets `--area-bg` and `--area-fg`; the `.area-button` class (what `SubmitButton` and a `filled` `ActionButton` use) reads them, with an ink border. Outside an area it falls back to ink.

**Finding your way.** Decided 2026-11-18, replacing the five tabs the owner said made no sense.

- Four tabs: Home, Calendar, Household, You. Shower, laundry and cleaning are not tabs: they are areas like dinner and shopping, and all eight are tiles on Home.
- Every screen below a tab starts with `BackLink`, top left, saying where it leads. The owner got stuck on screens without one.
- Every screen starts with a band: an area's screens in its colour (`AreaPage`), the screens that belong to no area (Calendar, Household, the rules, You) in ink (`TabHeader`). Home is the exception: it greets by name.
- Home is the one dashboard: what is yours to do (with the answer buttons for invitations right there), money both ways, a tile per area saying what matters now, the week ahead, and the notes on the board. On a phone they come in the order they need you: to-do, money, the week, the tiles, the board.
- "Yours to do" is sorted by what falls due first. Dinner invitations are asked two at a time; the rest are one line with a count.
- The calendar has three views, month, week and day (`?view=`), moved through with "Previous month" / "Next week" and so on. Every square on the month sheet is the same height: three things fit, with more it shows two and "and N more".
- What an admin can change is reachable from where it is used: "Change the rules" on the shower and laundry screens.
- From `lg` up the navigation is a column on the left. Home, Calendar and every area screen with something to put beside its list (`AreaPage`'s `aside`) use two columns; other screens widen to `max-w-3xl`.
- People show as their drawn avatar on their colour wherever something is theirs: who is in, who cooks, who is buying, whose note.

**Type.** Times and headlines use the `type-display` utility (Archivo, condensed, weight 800). Everything else is Schibsted Grotesk.

**Drawing.** Illustrations are hand-drawn line art with round caps and slightly uneven strokes, one per room (shower head, washing machine, broom), and they draw themselves once when they appear.

The three room drawings are the `RoomArt` component (`src/components/illustrations/room-art.tsx`). Lines use the current text colour.

**Booking a slot** looks like signing a paper sheet: tapping a free slot draws a pen circle around the time, then a squiggle under your name. Cancelling runs it backwards.

**Free slots must look tappable.** A free slot shows a filled "Book" button in the area's colour. That is enough: no dotted or dashed outline around the time before booking (tried and rejected). The pen circle appears only when the slot is booked. Never rely on the word "Free" alone.

**Booking answers at once, cancelling asks first.** A press on Book shows "Booking…" on the row straight away, and the row goes back with a reason if the server refuses. Cancel turns into "Keep it" and "Cancel 07:00?": one slip of the thumb must not give a slot away.

**Logo.** The house mascot: a carved wooden hand holding a trout. It must read clearly as a wooden hand and feel real and three-dimensional, not stiff or flat. Two earlier attempts built from simple geometric blocks were rejected for exactly that.

- Approved 2026-11-15. It is an ink line drawing with overlapping forms, hatching on shadow faces, fingernails, wood tones on the hand and fjord tones on the fish. It draws itself stroke by stroke, then the colour fades in.
- Source of truth is `design/logo/generate.mjs`. It writes the SVGs in `design/logo/` and the data file `src/components/logo/logo-data.ts`. Never edit the data file by hand. Use the `KubbeLogo` component in the app.
- Every detail line (hatching, grain, fin rays, spots) is clipped to the shape it belongs to, and hatching also to the single face it shades. Lines that spill over an edge or into a neighbouring face were the one thing rejected in the approved draft; keep it that way when adding detail.
- Proportions were traced by eye from a photo of the real carving. The photo itself stays out of this repo.
- A simplified cut is still needed for sizes under about 64 px.

**Check drawings by looking at them.** Never present an illustration or a screen without rendering it and viewing the result first. Render SVG to PNG (for example with `sharp`), and screenshot real pages and animation frames with headless Edge: `msedge --headless=new --window-size=500,900 --virtual-time-budget=<ms> --screenshot=<file> <url>` (Edge will not go narrower than about 500 px).

**Screens that read the session.** Cache Components is on, so anything that reads cookies must sit inside a Suspense boundary (the root layout has one). Each such page also sets `export const instant = false`, which tells Next.js the page is allowed to wait for the server. Without it the dev server reports an error on every load.

**Do not stack conflicting Tailwind classes.** `text-lg text-3xl` does not resolve to the last one; the order in the built CSS decides, and it put `text-lg` last. Give a component a named look to choose between instead (see `Field`).

**Ids that links point at exist once.** A note on the board and a happening have their id as an anchor (`/board#<id>`), and `:target` outlines what a link landed on. Only the full screen sets the id, never a preview of the same thing on Home, because of the next point.

**The previous screen stays in the page, hidden.** Next.js keeps the screen you navigated from mounted but hidden. Tests must therefore look only at visible elements (`.filter({ visible: true })`), and wait for a navigation to really finish (for example the day link getting `aria-current`) before pressing anything on the new screen.

**Never swap a button's type in place.** A button that turns from "ask" into "confirm" must be two elements with different `key`s. Reusing one element makes the first press also submit the form. See `ActionButton`.

**Forms after saving.** The browser resets a form to its old defaults after a server action, and selects and checkboxes do not pick up new ones. Give the form a `key` made of the saved values. Never a `key` made of how many things there are: a roommate adding something would then wipe what is being typed. A form that adds to a list holds its text in state and empties it when its own save succeeds (`QuickAddForm`, `DishForm`, `NoteForm`).

**A button says what it acts on.** In a list, give `ActionButton` `about`: the spoken name becomes the visible words and then the thing, "Bought: Oat milk". It starts with what is on the button, so someone using voice control can say what they see.

**Screenshots.** The browser tests save phone-sized screenshots of every screen to `test-shots/` (ignored by git). Look at them after changing a screen.

**People have their own colours.** `MEMBER_COLOURS` never contains an area colour or `barn`, so a dot beside a name never reads as an area. People's colours are deep, the newer area colours are light. Every one of them carries paper-coloured text at readable contrast; a unit test checks both.

**Contrast and focus.** Secondary text is `ink-soft` (#586072), chosen to pass 4.5:1 on paper and on the tinted rows. Focus rings are solid `ring-fjord` (or `ring-ink` on a coloured band), never a faint tint.

**Wording that is settled.** "Two in a row" (not "back to back"). Slot lengths through `describeSlotLength`: "20-minute slots", "2-hour slots". A blocked slot says "Leave a gap next to your slot", or "Leave a gap next to your 07:00 in Basement shower" when that slot is on another one (`describeGap`). Buttons that save say "Save". The sentence on the front page is the owner's own wording: do not rewrite it.

**A refused form says a sentence.** Actions answer with `problemIn(parsed.error)` (`src/lib/validation.ts`), never `issues[0].message`: the validator's own wording ("Invalid input: expected number, received NaN") must not reach a reader. Give `z.coerce.number("…")` and `.int("…")` a message of their own.

**Confirming.** Anything that removes or replaces goes through `ActionButton` with `confirm` worded as what will happen ("Remove Knut and cancel their bookings?"). It shows a "Keep as it is" button beside the question. An action whose result would not show on the screen returns a `message` saying what it did ("Dealt out again. 1 turn changed hands."). The shopping list is the exception: removing a thing there is instant and offers Undo in the toast (`offerUndo`), because the per-item question got in the way. Everything else that removes still confirms.

Allergies ("Allergies at the table") show in a `barn` panel at the top of a dinner for whoever cooks, separate from "I don't eat".

**No CSS Modules.** The Tailwind rule in `next.config.ts` treats every `.css` file as global, so `*.module.css` imports come back empty and the styles silently do not apply. Use Tailwind utilities, or a plain `.css` file with prefixed class names (see `src/components/logo/kubbe-logo.css`).

**Stroke-drawing gotcha.** A path with round caps that is fully dashed out still shows a dot at its start. Keep each stroke invisible (`stroke-opacity: 0`) until its own animation begins.

Standing brief:

- Bold, modern, simple. It must not look like a template.
- Line-drawing animation (SVG strokes that draw themselves) is the signature. Use it in the logo, empty states, and confirmations only. Motion elsewhere stays minimal.
- Respect `prefers-reduced-motion`: show the finished drawing with no animation.

## Fourth round (the owner's feedback of 2026-11-19)

Shipped the same day: the band at the top no longer runs edge to edge on a laptop; booking slots read down a column; the invite code is small, beside the greeting; a ninth tile, the calendar, makes Home's grid whole; the sidebar's area list opens and closes; the logo in the sidebar; a dryer drawing; every area can be switched off; notes show who and when, with a red cross and a thumbs-up; the calendar's week and day views; a dinner's overview as labelled lines; a dish's needs filled in on Enter, and ideas that fill the form instead of going straight to the vote; "I'll buy everything left"; a notice for someone an admin removed; real 404s.

He said he would send more.

## Two languages

English and Norwegian (bokmål), since 2026-11-19. One switch changes the whole app: on the front page, on sign-in and sign-up, and under You.

- **The English text is the key.** Write `t("Who's in")` or `` t`${count} to buy` ``; the Norwegian table in `src/lib/i18n/nb.ts` maps `"Who's in"` and `"{0} to buy"`. A text the table lacks comes out in English.
- **Every text a person reads goes through `t`.** In a server component or action: `const t = await getT()`. In a client component: `const t = useT()`. A pure function that words something takes `t` as its last argument, defaulting to English (`describeDue(today, lastDay, t)`), so its tests stay plain.
- **A text written where no reader is known** (a list of areas, a schema's message) is marked `m("Shower")` and translated where it is shown, `t(area.name)`.
- **Errors from server actions stay English in the action.** `FormError` and `ActionButton` say them in the reader's language with `t.loose(message)`, which also recognises a sentence with values in it ("Oat milk is already on the list."). Only where several messages are joined does the action translate them itself.
- **A sentence is one text.** Write `` t`Done, last ${weeks} weeks` ``, not three pieces around a value: the word order differs. Plurals are two texts, chosen in code (`` count === 1 ? t("1 note") : t`${count} notes` ``). Never put an untranslated word inside a translated sentence.
- **`npm test` fails if a text has no Norwegian.** `nb.test.ts` reads the source, lists every text, and names the file and line of any the table lacks, and any the table holds that the app no longer shows. Add the Norwegian in the same change as the English.
- **Dates** come from `describeDay(day, t)` and `shortDate(day, t)`, which use the reader's language for weekdays and months.
- **Words that are settled in Norwegian:** a household is "kollektiv", a roommate "romkamerat", a slot "tid", a cleaning turn "tur", being in for something "er med". The areas are Dusj, Klesvask, Rengjøring, Middag, Handleliste, Utgifter, Hva skjer and Oppslagstavle.
- **The choice** lives in the `kubbe-locale` cookie, so it works signed out, and on `profile.locale`, so signing in on another phone brings it along.
- **Claude answers in the reader's language** (`language` in `suggestDishes` and `suggestNeeds`). The built-in cookbook is written in English, but its answers are put into Norwegian through `cookbook-nb.ts` (`inLanguage`) on the server. The dish form still looks a dish up in the cookbook itself only for an English reader; a Norwegian reader asks the server, which answers from Claude or the cookbook in Norwegian.
- **Names given at creation are data.** A new household's "Dusj" and "Vaskemaskin" are named in the language of whoever starts it and stay that way for everyone. So do the descriptions of expenses made from the shopping list.
- Not translated: the titles in the browser tab, the text in the web app manifest, and the built-in cookbook's own text (its answers are translated, see above).

## Reminders

Web push, since 2026-12-16. Optional, and off until the keys are set (see Environment). Under You, "Reminders" has "Remind me on this phone" (or "this computer"), two boxes (dinners, cleaning turns; saved on `profile`, they apply to all of a person's devices), "Send me one to try" and "Stop reminding me on this phone". An iPhone or iPad without the app on the Home Screen gets an explanation of how to add it. The service worker is registered only when someone switches reminders on.

- **What is reminded.** Whoever cooks, 3 hours before. Everyone else who is in, and whoever cleans up, 1 hour before. Someone who has not answered, at 18:00 the day before, and only if somebody is in, so a fixed dinner day nobody has touched asks nobody. A cleaning turn at 09:00 on its first day (not if they took it over themselves) and at 09:00 on its last day if it is not done (a one-day chore only once). All times are in the household's time zone, the text in the reader's saved language. A message holds only the names of the household, dish and room. The rules are pure functions in `src/lib/push/due.ts`.
- **How often the route is called decides the precision.** Nothing is hard-coded. A run sends what falls due before the next run is expected, and expects the next run as far away as the longer of the last two gaps (`lookAhead`, kept in `reminder_run`). Once a day gives one morning message with the day's reminders; every 10 minutes gives each at its time. Several reminders for one person in one run are one message that opens Home. At night (22:00 to 07:00 household time) a reminder waits for the morning, unless the next run would be too late.
- **Schedule.** `vercel.json` has `0 6 * * *` (UTC: 07:00 in Norway in winter, 08:00 in summer), which is what the Hobby plan allows: once a day, at some point within that hour. The hour is chosen for Norway; a household far away gets it at night. A finer schedule needs Pro.
- **Subscriptions.** One belongs to a person on one browser (`push_subscription`, endpoint unique; at most 10 a person). Subscribing on a browser someone else used moves it to the new person. "Sign out" on a device gives up that device's subscription. "Sign out everywhere" deletes all of the person's. Leaving a household keeps them, since they belong to the person, and nothing is sent to someone with no household. A push service answering 404 or 410 deletes the subscription.
- **Tests.** Unit tests in `src/lib/push/*.test.ts` and the route test (`send.test.ts` verifies the VAPID signature and decrypts the body). `e2e/push.spec.ts` has two halves: without keys, and with keys, where the browser's `pushManager.subscribe` is replaced by a stand-in pointing at a local server that decrypts what arrives, because a headless browser has no push service. A real phone showing a notification has not been tested.

## Fifth PR: correctness and polish (2026-12-16)

- Stale actions say what happened; duplicate room names and impossible dates are refused; invisible text is stripped.
- Leaving or removing someone cleans up and says what it will do first.
- Signing in returns you to the screen you asked for. Cookbook answers and the rule line are in Norwegian.
- First-week cleaning turns are shared. The shopping list offers undo instead of a question. The cook sees allergies.
- An admin cancels a booking for someone away. Drafts survive a refresh. Migration 0012.

## Working agreements

- Small commits with clear messages, one concern each.
- Plan first for anything bigger than a small change, and get approval before writing app code.
- Sentence case in the UI. Write errors as what happened and what to do next.

## Second round of features (agreed 2026-11-16)

The owner asked for these after the MVP. Tick each off here as it ships; the answers below are his.

- [x] **Several showers, washers and dryers.** An admin adds and removes them; booking screens get a switcher.
- [x] **Navigation.** Tabs become Home, Shower, Laundry, Cleaning, Flat. "Flat" is a hub for everything else (dinner, happenings, shopping, expenses, noticeboard, people and settings).
- [x] **Noticeboard**, "like a virtual whiteboard": anyone writes a note. A note can also be a to-do, assigned to a person or to nobody, and ticked off.
- [x] **Shopping list** for the flat. Dinner ingredients that need buying land here.
- [x] **Expenses**, only if the link to shopping is truly logical: tick off what you bought, enter what you paid, and it becomes an expense split between people. Balances show who owes whom. Drop it rather than ship something confusing.
- [x] **Happenings.** Suggest something social with a time and place; roommates answer "I'm in" or not. Idea from the older project's calendar.
- [x] **Dinners.** Common dinners on fixed weekdays and one-off dates, with the roommates taking part. The dish is chosen by **suggest and vote**. Cooking is **volunteered each time**, not rotated. Each ingredient is either "we have it" or claimed by someone who will buy it. Someone can also volunteer to clean up after.
- [x] **AI dinner ideas with Claude.** Needs `ANTHROPIC_API_KEY`, which the owner adds himself. Without the key the app falls back to a built-in list of dishes, so nothing depends on it.
- [x] **Profiles.** A drawn avatar picked from a set (no photo upload, it fits the drawing style and needs no file storage), a bio, a few fun questions, and what the person does not eat (used for dinner ideas). Roommates can view each other's profile.
- [x] **Personal dashboard.** Home shows what you, specifically, need to do: your bookings, cleaning turns, dinner duties, to-dos assigned to you, unanswered happenings, money owed.
- [x] **Cleaning covers chores, not only rooms** (emptying the dishwasher, taking out the trash). The rota already allows any name and a daily rhythm; the wording and suggestions should say so.

Already true: several admins are possible ("Make admin" under Household).

Design for all of it: simple, animated, drawn. New areas get a drawing of their own and reuse the pen strokes (tick, strike, circle). They were first built on paper with ink only; the owner found that bland, and each has its own colour since 2026-11-18.

## Third round (the owner's feedback of 2026-11-18)

He tested the second round and sent one long message. Tick each off as it ships.

- [x] **Colour everywhere**, with the drawings, for the extras too.
- [x] **Navigation that makes sense**, and a way back from every screen.
- [x] **One dashboard** with everything: to-dos, invitations to answer, the board's notes, money owed both ways.
- [x] **A shared calendar** with people and their colours and who is in charge, as in the older project.
- [x] **Dinner:** only whoever plans it is in, with a toggle. Suggestions for what a dish needs as it is typed. Clear about whether a dish is decided. Avatars on it.
- [x] **Shopping:** who is buying each thing, shown with their avatar; the pen line through all of what was bought.
- [x] **Expenses:** uneven splits, and changing an expense.
- [x] **Noticeboard as a whiteboard,** with its notes on Home.
- [x] **Profiles that are fun to read.**
- [x] **Booking rules:** easy to find, a new shower or machine copies the settings of the one there is.
- [x] **Cleaning:** pick the day a rota starts.
- [x] **Wide screens** use the space.
- [x] **Claude Sonnet 5.5** as the model. His limits stand: 20 a day per person, 40 per household, 300 for the app.
- [x] **Ten test roommates** in two flats of five, as sub-agents on Claude Opus 5.5, using the app and reporting through their two admins. Done 2026-11-18 and 19: about 190 findings, fixed except what is listed under "Open items" as from the test roommates.
- [x] **Norwegian:** one switch for the whole app, and Claude's ideas in Norwegian too.
- [x] **Reminders.** Web push, for dinners and cleaning turns. Needs the keys in Vercel; see Reminders.

## Open items

Agreed or suggested, not done yet. Remove each when it ships.

Needs the owner:

- `ANTHROPIC_API_KEY` is in Vercel for Production since 2026-11-18. It is not set for Development, so locally the cookbook answers; check Claude on the live site.
- Google sign-in. He wants to be walked through the Google Cloud setup step by step. Before turning it on, check how the auth library links a Google login to an existing password account whose email was never verified.
- A domain, then email sending. Password reset and verified addresses depend on it. Until then a forgotten password cannot be recovered, and sign-up tells you whether an email already has an account.
- Reminders: set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` and `CRON_SECRET` in Vercel (see `.env.example`). On the Hobby plan the cron runs once a day, so reminders arrive as one morning message; a finer schedule in `vercel.json` needs Pro.
- Check a reminder on a real phone. Only the server side is tested.
- A separate Neon branch for local work and tests. The browser tests run against the live database. The database is in US East while the users are in Norway; an EU region would also make local work much faster.

Can be built any time:

- Repeating bookings.
- Push for the change feed's notices (off by default), reminders for bookings ("your shower slot starts in ten minutes", which needs a finer schedule than Hobby gives), and choosing the times of reminders.
- What is left of "what changed since you last looked": a quieter section for ordinary shared activity (who booked, who answered, what was added), which needs a "last looked" time per person, and notices for repayments that confirm themselves after 7 days (nothing runs when the days pass).
- Norwegian for the browser tab titles. Have a Norwegian speaker read the whole app once: the table was written in one go and checked only in screenshots.
- From the test roommates, asked for but not built:
  - A warning when a happening is suggested on top of a dinner or the other way round.
  - Changing a dinner's time once it is planned, and amounts on ingredients ("2 cans").
  - Moving between days in the calendar with the arrow keys.
  - Drawings on the empty states of the extras.
  - Redrawing the small icons in the same hand as the logo.
  - Moving the keyboard focus to what changed after an action, and tying a form's error to the field it is about.
- A security and correctness review of the extras was done 2026-11-16 and its findings fixed, except one:
  - Deleting a user account would cascade away the expenses they paid and unbalance the books. No screen deletes accounts yet: change those foreign keys to `restrict` before adding one.
- Dinners: a different time per fixed day (the table allows it, the form sets one time for all), removing a single ingredient, and a note on a dinner ("bring a friend").
- The `dinner_absence` table is no longer used; drop it in a later migration.
- A squiggle under "You" on a booked slot, from the first design sketch.
- Purge `removed_shopping_item` on a schedule: rows older than ten minutes are only cleared when someone next removes something.
- Longer or expiring join codes, and a content security policy beyond `frame-ancestors`.
- Keeping the eight-week cleaning tally when a room's rhythm changes.
- Clock-change days are only verified for Europe/Oslo with the default hours. Zones that change at midnight, and households open before 03:00, have known rough edges on those two days.

Live site: https://kubbe-zeta.vercel.app
