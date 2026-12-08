# Postern

**The virtual receptionist for salons and barbershops.** Postern answers customers' questions, books appointments straight into your diary, handles cancellations and takes messages - day and night - through a chat on your website or a link you share.

> Status: working prototype (v0.1). Zero runtime dependencies. Free to run.

## What's in the box

**Menu** (`/menu/<your-slug>`, public)
- Categories (Hair, Waxing, Nails, Body...), services with **options** (short / medium / long hair, each with its own price and time)
- **Bundles** (arms + legs + underarms for $80), **specials** (by day or date range, percent or dollars off, members only), **membership plans** (members recognised by mobile number)
- Multi-service bookings: time is the sum of the parts in 15-minute steps; the best single discount applies per item (never stacked)

**Texts** (confirmation on booking, reminder on the day, note on cancellation)
- Written to an outbox first; without credentials they are *simulated* so you can see exactly what customers would get
- Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` to send for real (and `PUBLIC_URL` so texts include a change/cancel link)
- Guards: max 6 texts per number per day, 400 per salon per day; the public demo salon never sends real texts

**For customers** (no login, no app)
- A chat page at `/b/<your-slug>` and an embeddable chat bubble (`/widget.js`)
- Understands plain English: *"book a men's cut Friday around 3 with Alex"*, *"how much is a colour?"*, *"cancel my booking"*
- Books with a booking code, applies your cancellation policy, takes a message when it can't help

**For the salon owner** (`/app`)
- Dashboard: bookings made by the assistant, booked value, **bookings made while closed**, chat-to-booking rate
- Bookings diary by week, with manual bookings, "done / no-show / cancel"
- Inbox: messages left for you, and every conversation transcript
- Services, team (who does which service) and the questions the assistant can answer
- Settings: hours, assistant name/tone/colour, booking rules, cancellation policy
- Install page with the share link, the website snippet, and a live preview
- Accounts: sign up, log in, change password, delete account
- **Admin panel**: platform stats, all salons, grant/revoke admin, delete accounts

**Marketing site** at `/` with a live, working demo chat in the hero (a public "Willow & Co Hair" demo salon that is pruned daily).

## Honest notes on "AI"

The assistant is a purpose-built, deterministic engine (`src/nlu.js` + `src/bot.js`): it parses dates, times, services, names and phone numbers from plain English and runs a booking state machine. It is **not** a large language model - that's deliberate for the prototype:

- it costs nothing to run and needs no API key
- it can only answer from the salon's own data, so it can't invent prices or promises
- it is fully unit-tested
- it understands typos, several services in one message ("arms legs and underarms wax"), hair lengths and bundles, but it is still rule-based: unusual phrasing falls back to taking a message

The `handleMessage()` boundary is where an LLM could be added later for open-ended questions. There is **no voice/phone** support yet. Texts need your own Twilio account (untested against live Twilio here).

## Run it

Requires **Node.js 22.13+** (uses the built-in `node:sqlite`; no `npm install`).

```bash
npm start        # http://localhost:3000
npm test         # 57 tests
```

Create an admin account:

```bash
npm run create-admin -- you@example.com 'a-long-password' 'Your Name'
```

For hosted deploys set `ADMIN_EMAIL` and `ADMIN_PASSWORD` instead; the server creates/refreshes that admin on startup. Other env vars: `PORT`, `HOST` (use `0.0.0.0` to expose), `DB_PATH` (default `data/postern.db`), `COOKIE_SECURE=1` (behind HTTPS), `POSTERN_NOW=YYYY-MM-DDTHH:MM` (pin the clock for demos/tests).

## How it works

```
server.js            entry: DB, demo salon, HTTP server
src/app.js           routes, validation, security headers, request pipeline
src/bot.js           conversation state machine (booking / cancel / message flows)
src/nlu.js           dates, times, names, phones, services, intents, FAQ matching
src/availability.js  opening hours, staff, free slots, conflict checks
src/store.js         data access + transactional booking creation
src/db.js            SQLite schema, nestable transactions
src/auth.js          scrypt passwords, sessions, rate limiter
public/              landing page, owner app, customer chat, widget
test/                nlu, bot (full conversations) and API tests
```

Bookings are re-checked **inside a transaction** at the moment of booking, so two customers can't take the same slot (tested). All times are stored in the salon's local time zone.

## Security notes

- Passwords: scrypt + per-user salt, timing-equalised login, rate-limited login/sign-up/chat
- Sessions: 256-bit random tokens (only the hash is stored), `HttpOnly` + `SameSite=Lax`
- CSRF: writes must be `application/json`; mismatched `Origin` is rejected
- Every owner query is scoped to the logged-in salon (tested); output is HTML-escaped; strict CSP (only the chat page may be framed)
- Chat tokens are random and scoped to one salon; the demo salon cannot be logged into
- Before going public: serve over HTTPS and use a shared rate-limit store if running several instances

## Roadmap ideas

Two-way texting (reply to cancel), Google Calendar sync, voice (phone) answering, deposits at booking, an LLM fallback for open-ended questions, per-person hours and days off, multiple locations, email verification and password reset.

## License

MIT
