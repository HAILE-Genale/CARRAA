# CARRAA

**Pick. Spin. Win.** CARRAA is a live number-draw platform for organizers running community prize draws. Participants choose one number, send payment proof, and watch the same ranked winner reveal on a shared spinning wheel.

- **Live app:** [carraa.vercel.app](https://carraa.vercel.app)
- **Organizer control room:** [carraa.vercel.app/organizer](https://carraa.vercel.app/organizer)
- **Worker API health:** [carraa.hurisa-ticket.workers.dev/api/health](https://carraa.hurisa-ticket.workers.dev/api/health)

## What it does

### Organizer

- Create a draw with a prize description, entry price, number range, and custom rules. CARRAA displays the standard CBE and Telebirr payment details automatically.
- Set a payout ladder with **1 to 10 places**. Add or remove rows to choose the number of winners and assign an amount to each rank.
- See the projected full draw pool, total listed payouts, and amount left unassigned.
- Publish a participant link, review payment screenshots, and confirm or reject each entry.
- Close entries and start a spin when enough approved entries are ready for the configured places.
- Review the number board and ranked winners. Remove draft, closed, or completed draws after confirmation. Open draws must be closed first.

### Participant and live draw

- Open a shared draw link, review its payout ladder and rules, and reserve one available number.
- Use the CBE or Telebirr account shown on the home page and draw page, then upload a payment screenshot. Payment must be confirmed before participation. The organizer reviews it in CARRAA.
- Watch the shared wheel stop once for each configured rank. Each winner sees their place and assigned amount.

CARRAA records the configured awards; organizers arrange the actual money transfers. CARRAA does not process payments.

## Standard payment accounts

- CBE: `1000348269953`
- Telebirr: `0965315695`
- Account name: **Haile Genale Udessa**

Participants must pay and have their payment confirmed to participate. They can watch the wheel spin live in CARRAA and follow the result in real time.

## Example payout ladder

For 10 entries at ETB 300 each:

| Rank | Assigned award |
| --- | ---: |
| 1st | ETB 1,500 |
| 2nd | ETB 600 |
| 3rd | ETB 400 |

The draw setup shows an estimated ETB 3,000 pool, ETB 2,500 in listed awards, and ETB 500 unassigned. These values are examples; each organizer can set their own places and amounts.

## How the live draw works

The organizer closes entries and starts the spin. CARRAA randomly selects the required number of distinct approved entries, saves the result and rank assignments in D1, then gives every live viewer the same draw timestamp and ordered results. Viewer pages poll for the start and play the wheel animation against that shared timestamp.

Number reservations use a unique database constraint. If two participants try to reserve the same number at the same time, one reservation succeeds and the other is told to choose another number.

## Technology

- **Frontend:** static HTML, CSS, and browser JavaScript in `public/`.
- **API:** Cloudflare Worker in `worker/index.js`.
- **Database:** Cloudflare D1 with SQL migrations in `migrations/`.
- **Frontend hosting:** Vercel, with `/api/*` rewrites to the Worker.
- **Dependencies:** Wrangler and Playwright Core for development and checks. No frontend framework or paid runtime dependency.

Payment screenshots are resized in the browser before upload and stored with their entries in D1. The proof endpoint requires the owning organizer's authenticated session.

## Repository layout

```text
public/       Frontend app, styles, and static assets
worker/       Cloudflare Worker API
migrations/   D1 schema migrations
scripts/      API, browser, and live verification scripts
wrangler.jsonc Cloudflare Worker and D1 configuration
vercel.json   Vercel static hosting and API rewrites
```

## Run locally

Requirements: Node.js and npm. From the repository root:

```powershell
npm install
npm run db:local
```

Create a local `.dev.vars` file (it is ignored by Git):

```text
SETUP_CODE=4826
SESSION_SECRET=replace-with-a-long-random-local-secret
```

Use any local four-digit setup code. Start the Worker and static app:

```powershell
npm run dev
```

Open <http://127.0.0.1:8787>. The first organizer account is created from `/organizer` with the local setup code. Organizer passwords must have at least four characters; choose a longer password for real use.

## Install CARRAA

CARRAA is an installable progressive web app. On Android or desktop, open the app in Chrome or Edge and choose **Install app** from the browser menu. On iPhone or iPad, open it in Safari, tap **Share**, then **Add to Home Screen**.

The app shell and static interface are cached for an offline launch. Live draw data, sign-in, number reservations, payment proof uploads, and synchronized spins need an internet connection.

## Checks

Keep the local Worker running. The smoke check creates a temporary draw, tests simultaneous number reservations, submits and reviews screenshot proofs, checks configured ranked awards, spins, and removes its test draws.

```powershell
$env:CARRAA_SETUP_CODE='4826'
$env:CARRAA_QA_EMAIL='qa@carraa.local'
$env:CARRAA_QA_PASSWORD='your-local-qa-password'
npm run test:smoke
npm run test:visual
```

The smoke test uses the setup code only if the local organizer account does not exist yet. The visual check uses the installed Chrome browser and saves screenshots under `artifacts/qa/` (ignored by Git). It exercises responsive layouts, dynamic payout rows, participant screenshot upload, organizer review, and the live wheel.

To check the public deployment:

```powershell
$env:CARRAA_URL='https://carraa.vercel.app'
npm run verify:live
```

## Deploy

The production Worker uses the `carraa` D1 database configured in `wrangler.jsonc`. Authenticate Wrangler and Vercel for the target accounts before deploying.

1. Apply pending D1 migrations:

   ```powershell
   npm run db:remote
   ```

2. Set Cloudflare Worker secrets when setting up a new environment. Keep these values out of Git:

   ```powershell
   npx wrangler secret put SESSION_SECRET
   npx wrangler secret put SETUP_CODE
   ```

   `SESSION_SECRET` signs organizer sessions. `SETUP_CODE` is the one-time first-organizer setup PIN; setup closes after the first organizer account is created.

3. Deploy the Worker and its static assets:

   ```powershell
   npm run deploy
   ```

4. Deploy the Vercel frontend from the linked project:

   ```powershell
   npm exec --yes vercel -- --prod --yes
   ```

Set the allowed frontend origins in `ALLOWED_ORIGINS` in `wrangler.jsonc` when using a different domain.
